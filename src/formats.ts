import fs from "node:fs";
import path from "node:path";
import { normalizeBlockContent, parseDocument } from "./anchors";
import { LeakError, ConfigError } from "./errors";
import {
  INDEX_FILE,
  INDEX_TEMPLATE,
  README_TEMPLATE,
  SCENARIO_DIR,
  SCENARIO_TEMPLATE_FILES,
} from "./scenarios";
import { scanLeaks } from "./validator";
import type { ProjectConfig } from "./types";

export type Target = "workbuddy" | "claude-code" | "cursor" | "agent-plugin";

export interface TargetSpec {
  target: Target;
  /** manifest 所在目录（空串表示根目录） */
  manifestDir: string;
  manifestFile: string;
  marketplaceFile: string;
  /** skill 目录在包内的相对路径 */
  skillPath: string;
  label: string;
}

export const TARGETS: Record<Target, TargetSpec> = {
  workbuddy: {
    target: "workbuddy",
    manifestDir: ".codebuddy-plugin",
    manifestFile: "plugin.json",
    marketplaceFile: "marketplace.json",
    skillPath: "skills",
    label: "WorkBuddy / CodeBuddy",
  },
  "claude-code": {
    target: "claude-code",
    manifestDir: ".claude-plugin",
    manifestFile: "plugin.json",
    marketplaceFile: "marketplace.json",
    skillPath: "skills",
    label: "Claude Code",
  },
  cursor: {
    target: "cursor",
    manifestDir: ".cursor-plugin",
    manifestFile: "plugin.json",
    marketplaceFile: "marketplace.json",
    skillPath: "skills",
    label: "Cursor Plugin",
  },
  "agent-plugin": {
    target: "agent-plugin",
    manifestDir: "",
    manifestFile: "plugin.json",
    marketplaceFile: "marketplace.json",
    skillPath: "skills",
    label: "Agent Plugins 开放标准",
  },
};

export function resolveTargets(cfg: ProjectConfig): Target[] {
  const raw = cfg.targets ?? ["workbuddy", "claude-code", "cursor"];
  return raw.filter((t): t is Target => t in TARGETS);
}

/** 生成 plugin manifest */
export function buildPluginManifest(cfg: ProjectConfig, target: Target): Record<string, unknown> {
  const spec = TARGETS[target];
  const manifest: Record<string, unknown> = {
    name: cfg.name,
    version: cfg.version_string ?? "0.1.0",
    description: cfg.description ?? "",
  };
  // CLI 走插件根目录的 bin/ 机制：启用插件时自动进 PATH。
  // 不放 plugin.json 的 bin 字段——那不是官方字段，会被 strip。
  if (target === "agent-plugin") {
    manifest.$schema = "https://agentplugins.dev/schema/plugin.json";
  }
  // skills 必须是目录路径；默认 skills/ 本来就会被扫描，这里显式声明以便非标准布局也能发现
  if (cfg.playbook?.skill) {
    manifest.skills = [`./${spec.skillPath}`];
  }
  void spec;
  return manifest;
}

/** 生成 marketplace 清单（单插件） */
export function buildMarketplace(cfg: ProjectConfig, target: Target): Record<string, unknown> {
  const spec = TARGETS[target];
  return {
    name: `${cfg.name}-marketplace`,
    description: `${cfg.name} plugin marketplace`,
    plugins: [
      {
        name: cfg.name,
        version: cfg.version_string ?? "0.1.0",
        description: cfg.description ?? "",
        source: "./",
      },
    ],
  };
}

export interface PublishResult {
  target: Target;
  outDir: string;
  manifestPath: string;
  files: string[];
  warnings: string[];
}

/**
 * 为一个 target 生成发布包：
 *   1. 把 base 目录按锚点合成纯净版（keepAnchors=false，不含私有 overlay）
 *   2. 复制 references/ 等配套文件
 *   3. 生成 manifest 与 marketplace
 *   4. 泄露扫描：命中 error 级规则则拒绝
 */
export function buildPublishPackage(
  projectDir: string,
  cfg: ProjectConfig,
  target: Target,
  outRoot: string
): PublishResult {
  const spec = TARGETS[target];
  if (!cfg.playbook?.skill || !cfg.playbook.base) {
    throw new ConfigError(`包 ${cfg.name} 没有配置 playbook，无法生成 plugin 包`);
  }

  const baseDir = path.resolve(projectDir, cfg.playbook.base);
  const skillMd = path.join(baseDir, "SKILL.md");
  if (!fs.existsSync(skillMd)) {
    throw new ConfigError(`找不到 base SKILL.md：${skillMd}`);
  }

  const raw = fs.readFileSync(skillMd, "utf8");
  // 泄露扫描只针对文档。CLI bundle 是编译产物，里面的 PASSWORD 是环境变量名不是凭据。
  const baseDoc = parseDocument(raw, "base", skillMd);
  let clean = raw;
  const sorted = [...baseDoc.blocks].sort((a, b) => b.lineStart - a.lineStart);
  for (const block of sorted) {
    const content = normalizeBlockContent(block.content);
    clean = clean.slice(0, block.lineStart) + content + clean.slice(block.lineEnd);
  }

  const leakIssues = scanLeaks(clean, cfg.leakRules, path.join(cfg.playbook.skill, "SKILL.md"));

  // 场景模板会随包分发，同样过泄露扫描；base 里没有则用内置模板
  const baseScenarios = path.join(baseDir, SCENARIO_DIR);
  const scenarioTemplates: Array<{ name: string; text: string }> = [];
  for (const name of SCENARIO_TEMPLATE_FILES) {
    const f = path.join(baseScenarios, name);
    const text =
      fs.existsSync(f) && fs.statSync(f).isFile()
        ? fs.readFileSync(f, "utf8")
        : name === INDEX_FILE
          ? INDEX_TEMPLATE
          : README_TEMPLATE;
    scenarioTemplates.push({ name, text });
    leakIssues.push(...scanLeaks(text, cfg.leakRules, path.join(cfg.playbook.skill, SCENARIO_DIR, name)));
  }

  const errors = leakIssues.filter((i) => i.level === "error");
  if (errors.length > 0) {
    throw new LeakError(
      `泄露扫描未通过，拒绝发布 ${target}：\n${errors.map((e) => `  - ${e.message} (${e.file})`).join("\n")}`,
      errors
    );
  }

  const outDir = path.join(outRoot, target);
  const skillDir = path.join(outDir, spec.skillPath, cfg.playbook.skill);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), clean, "utf8");

  // 复制 base 目录下除 SKILL.md 外的配套文件
  const copyRecursive = (src: string, dst: string, isRoot = false) => {
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (isRoot && entry.name === "SKILL.md") continue;
      // scenarios/ 只分发白名单模板，用户在运行时目录写的场景永远不进包
      if (isRoot && entry.name === SCENARIO_DIR) continue;
      const s = path.join(src, entry.name);
      const d = path.join(dst, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        copyRecursive(s, d);
      } else if (entry.isFile()) {
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
      }
    }
  };
  copyRecursive(baseDir, skillDir, true);

  // 写入场景模板（base 没有 scenarios/ 时也生成，保证发布包自带模板）
  const outScenarios = path.join(skillDir, SCENARIO_DIR);
  fs.mkdirSync(outScenarios, { recursive: true });
  for (const t of scenarioTemplates) {
    fs.writeFileSync(path.join(outScenarios, t.name), t.text, "utf8");
  }

  // CLI：把 CI 预构建的单文件放进插件根 bin/，插件启用时自动进 PATH。
  // 无 bundle 时不创建 bin/，避免空目录触发加载器警告。
  const cliWarnings: string[] = [];
  if (cfg.cli?.bin && cfg.cli.bundle) {
    const bundleSrc = path.resolve(projectDir, cfg.cli.bundle);
    if (!fs.existsSync(bundleSrc)) {
      throw new ConfigError(
        `找不到 CLI 预构建产物：${bundleSrc}（先在 CI 里用 esbuild 生成，或去掉 cli.bundle 配置）`
      );
    }
    const binDir = path.join(outDir, "bin");
    fs.mkdirSync(binDir, { recursive: true });
    const binName = cfg.cli.bin;
    // POSIX：单文件本身带 shebang，直接命名为零扩展名的命令
    fs.copyFileSync(bundleSrc, path.join(binDir, binName));
    fs.chmodSync(path.join(binDir, binName), 0o755);
    // Windows：.cmd 包装，转发到 node 执行同一份 bundle
    fs.writeFileSync(
      path.join(binDir, `${binName}.cmd`),
      `@echo off\r\nnode "%~dp0${binName}" %*\r\n`,
      "utf8"
    );
    cliWarnings.push(`CLI 已打包到 bin/${binName}（插件启用时自动进 PATH）`);
  } else if (cfg.cli?.bin) {
    cliWarnings.push(
      `包声明了 CLI ${cfg.cli.bin} 但未配置 cli.bundle，发布包不含 CLI；使用者需自行安装`
    );
  }

  // manifest
  const manifestDir = spec.manifestDir ? path.join(outDir, spec.manifestDir) : outDir;
  fs.mkdirSync(manifestDir, { recursive: true });
  const manifestPath = path.join(manifestDir, spec.manifestFile);
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(buildPluginManifest(cfg, target), null, 2) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(manifestDir, spec.marketplaceFile),
    JSON.stringify(buildMarketplace(cfg, target), null, 2) + "\n",
    "utf8"
  );

  // README
  fs.writeFileSync(
    path.join(outDir, "README.md"),
    `# ${cfg.name}\n\n${cfg.description ?? ""}\n\nGenerated by buddy-kit for ${spec.label}.\n`,
    "utf8"
  );

  const files: string[] = [];
  const walk = (dir: string, rel = "") => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else files.push(r.replace(/\\/g, "/"));
    }
  };
  walk(outDir);

  return {
    target,
    outDir,
    manifestPath,
    files,
    warnings: [
      ...cliWarnings,
      ...leakIssues.filter((i) => i.level === "warning").map((i) => i.message),
    ],
  };
}
