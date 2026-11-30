import fs from "node:fs";
import path from "node:path";
import { merge } from "./merger";
import { scenarioDir, snapshotScenarios } from "./scenarios";
import { paths, writeJson } from "./state";
import { hasErrors, scanLeaks, validateAll } from "./validator";
import type { LeakRule, ValidationIssue } from "./types";

export interface BuildOptions {
  /** 输出目录，默认 ~/.agents/skills/<skill> */
  outDir?: string;
  /** 是否保留锚点标记（仅 overlay 旧模式） */
  keepAnchors?: boolean;
  /** 自定义泄露规则 */
  leakRules?: LeakRule[];
  /** 只校验不落盘 */
  checkOnly?: boolean;
  /**
   * 旧模式：提供 overlay 目录时按锚点合并。
   * 默认不提供 —— 产品文件原样复制，用户场景放在 scenarios/ 里独立保留。
   */
  overlayDir?: string;
}

export interface BuildResult {
  skill: string;
  outDir: string;
  mode: "scenarios" | "overlay";
  overlays: string[];
  applied: Array<{ id: string; action: string; source: string }>;
  scenariosPreserved: boolean;
  warnings: string[];
  issues: Array<{ level: string; code: string; message: string; file?: string }>;
}

const OVERLAY_FILE = "SKILL.overlay.md";

/** 初始化 overlay 模板（旧模式，保留兼容） */
export function initOverlay(overlayDir: string, anchorIds: string[]): string {
  fs.mkdirSync(overlayDir, { recursive: true });
  const file = path.join(overlayDir, OVERLAY_FILE);
  if (fs.existsSync(file)) return file;

  const blocks = anchorIds.length
    ? anchorIds
        .map(
          (id) =>
            `<!-- @replace:${id} -->\n<!-- 在这里写你的 ${id} 场景，改完把注释替换成内容 -->\n<!-- /overlay -->`
        )
        .join("\n\n")
    : "<!-- 暂无可用锚点。先在 base/SKILL.md 里定义 <!-- @overlay:id --> -->";

  const template = `# Overlay for this buddy\n\n本地差异层。buddy-kit update 永不覆盖本目录。\n\n${blocks}\n`;
  fs.writeFileSync(file, template, "utf8");
  return file;
}

/** 递归收集目录下指定扩展名的文件 */
function collectFiles(dir: string, exts: string[], rel = ""): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = path.join(rel, e.name).replace(/\\/g, "/");
    if (e.isDirectory()) out.push(...collectFiles(path.join(dir, e.name), exts, r));
    else if (e.isFile() && exts.some((x) => e.name.toLowerCase().endsWith(x))) {
      out.push(r);
    }
  }
  return out;
}

/**
 * 安装/更新运行时 skill。
 *
 * 新模式（默认）：
 *   - base 下的 SKILL.md 与 references/ 等「产品文件」原样复制，每次更新都替换
 *   - outDir 下已有的 scenarios/ 先摘出、写完后放回 —— 用户场景永不被覆盖
 *
 * 旧模式（传入 overlayDir）：
 *   - 仍按锚点把 overlay 合进 SKILL.md，用于兼容已建好的项目
 *   - scenarios/ 同样保留
 */
export function buildSkill(
  baseDir: string,
  skill: string,
  options: BuildOptions = {}
): BuildResult {
  const baseFile = path.join(baseDir, "SKILL.md");
  if (!fs.existsSync(baseFile)) {
    throw new Error(`找不到 base SKILL.md：${baseFile}`);
  }
  const baseText = fs.readFileSync(baseFile, "utf8");
  const rules = options.leakRules;
  const mode = options.overlayDir ? "overlay" : "scenarios";

  // 校验
  let issues: ValidationIssue[] = [];
  let overlays: Array<{ name: string; text: string }> = [];

  if (mode === "overlay") {
    const overlayDir = options.overlayDir as string;
    const overlayFiles = fs.existsSync(overlayDir)
      ? fs
          .readdirSync(overlayDir)
          .filter((f) => f.endsWith(".md"))
          .sort()
          .map((f) => path.join(overlayDir, f))
      : [];
    overlays = overlayFiles.map((f) => ({
      name: path.basename(f),
      text: fs.readFileSync(f, "utf8"),
    }));
    issues = validateAll(baseText, overlays, rules);
  } else {
    // 新模式：base 全目录都要过泄露扫描，不只是 SKILL.md
    for (const rel of collectFiles(baseDir, [".md", ".yaml", ".yml", ".json"])) {
      const abs = path.join(baseDir, rel);
      if (rel.startsWith("scenarios/") || rel === "scenarios") continue;
      issues.push(...scanLeaks(fs.readFileSync(abs, "utf8"), rules, rel));
    }
  }

  if (hasErrors(issues) && !options.checkOnly) {
    const errs = issues.filter((i) => i.level === "error");
    throw new Error(
      `校验失败，拒绝合成：\n${errs.map((i) => `  - [${i.code}] ${i.message} (${i.file ?? ""})`).join("\n")}`
    );
  }

  const outDir = options.outDir ?? paths.skillDir(skill);

  if (options.checkOnly) {
    return {
      skill,
      outDir,
      mode,
      overlays: overlays.map((o) => o.name),
      applied: [],
      scenariosPreserved: fs.existsSync(scenarioDir(outDir)),
      warnings: issues.map((i) => `${i.level}: ${i.message}`),
      issues,
    };
  }

  // 关键：先把用户场景摘出来，再重建产品文件，最后原样放回
  const restoreScenarios = snapshotScenarios(outDir);
  const hadScenarios = fs.existsSync(scenarioDir(outDir));

  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  if (fs.existsSync(outDir)) fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 复制 base 全部文件（含 base 自带的 scenarios 模板）；旧模式只对 SKILL.md 做合并
  const copy = (src: string, dst: string, isRoot = false) => {
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, e.name);
      const d = path.join(dst, e.name);
      if (e.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        copy(s, d);
      } else if (e.isFile()) {
        if (isRoot && e.name === "SKILL.md" && mode === "overlay") continue;
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
      }
    }
  };
  copy(baseDir, outDir, true);

  let mergedApplied: Array<{ id: string; action: string; source: string }> = [];
  let mergedWarnings: string[] = [];
  if (mode === "overlay") {
    const merged = merge(baseText, overlays, { keepAnchors: options.keepAnchors ?? true });
    fs.writeFileSync(path.join(outDir, "SKILL.md"), merged.text, "utf8");
    mergedApplied = merged.applied;
    mergedWarnings = merged.warnings;
  }

  restoreScenarios();

  writeJson(path.join(outDir, ".buddy-kit-build.json"), {
    skill,
    mode,
    base: baseDir,
    overlays: overlays.map((o) => o.name),
    applied: mergedApplied,
    scenariosPreserved: hadScenarios,
    builtAt: new Date().toISOString(),
  });

  const warnings = [...mergedWarnings, ...issues.filter((i) => i.level === "warning").map((i) => i.message)].filter(
    (w, i, arr) => arr.indexOf(w) === i
  );

  return {
    skill,
    outDir,
    mode,
    overlays: overlays.map((o) => o.name),
    applied: mergedApplied,
    scenariosPreserved: hadScenarios,
    warnings,
    issues,
  };
}

/** 从 base 提取锚点 id，供 initOverlay 用（旧模式） */
export function baseAnchorIds(baseDir: string): string[] {
  const file = path.join(baseDir, "SKILL.md");
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const ids: string[] = [];
  for (const m of text.matchAll(/<!--\s*@overlay:([A-Za-z0-9_.-]+)\s*-->/g)) {
    ids.push(m[1]);
  }
  return [...new Set(ids)];
}
