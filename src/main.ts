#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { baseAnchorIds, buildSkill, initOverlay } from "./builder";
import { describeError, errorCodeFor, exitCodeFor, UsageError } from "./errors";
import { buildPublishPackage, resolveTargets, TARGETS, type Target } from "./formats";
import {
  addCatalog,
  fetchCatalog,
  installPackage,
  listPackages,
  removeCatalog,
  resolvePackage,
  uninstallPackage,
  updatePackage,
} from "./market";
import { run } from "./process";
import { scanLocalDir, scanOrg } from "./scan";
import { DISCOVERY_BLOCK, initScenarioDir, listScenarios } from "./scenarios";
import {
  ensureLayout,
  findInstalled,
  loadCatalogs,
  loadProjectConfig,
  loadState,
  paths,
  saveCatalogManifest,
  saveCatalogs,
  writeJson,
} from "./state";
import type { CatalogEntry, CommandResult, ProjectConfig } from "./types";

const VERSION = "0.1.0";

const HELP = `buddy-kit ${VERSION} — buddy CLI 与 playbook 的包管理器

用法:
  buddy-kit <command> [args] [options]

市场源:
  buddy-kit catalog add <name> <url> [--scan] [--ref <branch>]
                                        --scan: URL 是 GitHub/GitLab 组织，扫描后注册
  buddy-kit catalog list
  buddy-kit catalog remove <name>
  buddy-kit catalog fetch <name>
  buddy-kit catalog scan <org-url> [--out <file>] [--include <re>] [--exclude <re>] [--provider <github|gitlab>]
                                        扫描 GitHub/GitLab（含自托管）组织，生成 catalog.json
  buddy-kit catalog import <name> <file>  导入本地 catalog.json 作为市场源（配合 scan 使用）
  buddy-kit catalog add-local <name> <dir> [--include <re>] [--exclude <re>]
                                        扫描本地目录下的 buddy 项目，安装时免 clone

发现与安装:
  buddy-kit list [catalog]              列出市场上可用的包
  buddy-kit search <keyword>            按关键词搜索
  buddy-kit install <name[@catalog]>    安装 CLI + playbook
  buddy-kit update <name>               替换产品文件，scenarios/ 原样保留
  buddy-kit uninstall <name>            卸载（场景先备份到 ~/.buddy-kit/scenarios-backup）
  buddy-kit status                      查看已安装包

playbook 维护:
  buddy-kit build <project-dir>         复制 base -> ~/.agents/skills，保留 scenarios/
  buddy-kit check <project-dir>         泄露扫描 + 结构校验（不落盘）
  buddy-kit scenario init <project-dir> 初始化项目内的 scenarios/ 模板
  buddy-kit scenario path <name>        打印某包运行时的场景目录
  buddy-kit scenario list <name>        列出某包的场景文件
  buddy-kit overlay init <project-dir>  生成 overlay 模板（旧模式，兼容用）
  buddy-kit overlay path <name>         打印某包的 overlay 目录

发布:
  buddy-kit publish <project-dir> [--out <dir>] [--target <t1,t2>]
                                        生成 plugin 包（脱敏）
  buddy-kit init <dir> [--name <name>]  初始化 buddy 项目骨架

其它:
  buddy-kit doctor                      体检
  buddy-kit --help  |  --version

退出码: 0 成功 | 1 错误 | 2 用法/配置 | 3 未找到 | 4 网络/git/npm | 5 锚点/泄露

示例:
  buddy-kit catalog add my-buddies https://github.com/me/buddy-market.git
  buddy-kit install sls-query@my-buddies
  buddy-kit build D:/workspace/tools/slsBuddy
  buddy-kit publish D:/workspace/tools/slsBuddy --target workbuddy,claude-code,cursor
`;

interface Parsed {
  values: Record<string, string | boolean | string[] | undefined>;
  positionals: string[];
}

function parseCli(argv: string[]): Parsed {
  const r = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      ref: { type: "string" },
      out: { type: "string" },
      target: { type: "string" },
      branch: { type: "string" },
      include: { type: "string" },
      exclude: { type: "string" },
      name: { type: "string" },
      base: { type: "string" },
      skill: { type: "string" },
      json: { type: "boolean" },
      scan: { type: "boolean" },
      provider: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "V" },
    },
  });
  return { values: r.values as Parsed["values"], positionals: r.positionals };
}

function need(args: string[], index: number, what: string): string {
  const v = args[index];
  if (!v) throw new UsageError(`缺少参数：${what}`);
  return v;
}

function str(v: string | boolean | string[] | undefined, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function buildFromProject(dir: string, opts: { checkOnly?: boolean } = {}) {
  const cfg = loadProjectConfig(dir);
  if (!cfg.playbook?.skill || !cfg.playbook.base) {
    throw new UsageError(`项目 ${cfg.name} 没有配置 playbook.skill / playbook.base`);
  }
  const baseDir = path.resolve(dir, cfg.playbook.base);
  return buildSkill(baseDir, cfg.playbook.skill, {
    checkOnly: opts.checkOnly,
    leakRules: cfg.leakRules,
  });
}

/** 建一个最小项目骨架 */
function initProject(dir: string, name: string): string[] {
  fs.mkdirSync(dir, { recursive: true });
  const created: string[] = [];

  const cfgFile = path.join(dir, "buddy-kit.config.json");
  if (!fs.existsSync(cfgFile)) {
    const cfg: ProjectConfig = {
      version: 1,
      name,
      description: `${name} buddy`,
      playbook: { skill: `${name}-playbook`, base: "skills/base" },
      targets: ["workbuddy", "claude-code", "cursor"],
    };
    writeJson(cfgFile, cfg);
    created.push(cfgFile);
  }

  const skillName = `${name}-playbook`;
  const baseDir = path.join(dir, "skills", "base");
  fs.mkdirSync(baseDir, { recursive: true });
  const skillFile = path.join(baseDir, "SKILL.md");
  if (!fs.existsSync(skillFile)) {
    fs.writeFileSync(
      skillFile,
      `---\nname: ${skillName}\ndescription: ${name} playbook（通用基线）\nagent_created: true\n---\n\n# ${name} playbook\n\n## 简介\n\n通用说明。本文件是产品文件，由 buddy-kit 安装/更新时替换，请不要在这里写自己的场景。\n\n## 工作流\n\n通用流程骨架。\n\n${DISCOVERY_BLOCK}\n`,
      "utf8"
    );
    created.push(skillFile);
  }

  // 新模型：场景目录放用户数据，SKILL.md 只留发现约定，不放锚点
  const scenarioInfo = initScenarioDir(baseDir, skillName);
  created.push(scenarioInfo.dir, scenarioInfo.indexFile);
  return created;
}

function render(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
}

async function dispatch(argv: string[]): Promise<CommandResult> {
  const { values, positionals } = parseCli(argv);
  const command = positionals[0] ?? "";
  const args = positionals.slice(1);

  if (values.version) return { ok: true, command: "version", message: VERSION };
  if (!command || values.help) {
    process.stdout.write(HELP + "\n");
    return { ok: true, command: "help" };
  }

  ensureLayout();

  switch (command) {
    case "init": {
      const dir = path.resolve(need(args, 0, "项目目录"));
      const name = str(values.name, path.basename(dir));
      const created = initProject(dir, name);
      return { ok: true, command, message: `已初始化 ${name}`, data: { dir, created } };
    }

    case "catalog": {
      const sub = need(args, 0, "catalog 子命令");
      if (sub === "add") {
        const name = need(args, 1, "市场源名称");
        const url = need(args, 2, "组织 URL 或 git url");

        // --scan: URL 是 GitHub/GitLab 组织，扫描后注册为本地源
        if (values.scan) {
          const result = await scanOrg(url, {
            branch: str(values.branch) || undefined,
            include: str(values.include) || undefined,
            exclude: str(values.exclude) || undefined,
          });
          fs.mkdirSync(paths.catalogFiles(), { recursive: true });
          const file = path.join(paths.catalogFiles(), `${name}.json`);
          writeJson(file, result.manifest);
          const catalogs = loadCatalogs();
          const existing = catalogs.find((c) => c.name === name);
          const entry: CatalogEntry = existing ?? {
            name,
            url: file,
            type: "local",
            addedAt: new Date().toISOString(),
          };
          entry.url = file;
          entry.type = "local";
          entry.lastFetched = new Date().toISOString();
          if (!existing) catalogs.push(entry);
          saveCatalogs(catalogs);
          saveCatalogManifest(name, result.manifest);
          return {
            ok: true,
            command,
            message: `已扫描 ${result.provider} 组织 ${result.source}：${result.manifest.packages.length} 个包，注册为 ${name}`,
            data: { source: result.source, provider: result.provider, scanned: result.scanned, packages: result.manifest.packages.length, file },
          };
        }

        const entry = addCatalog(name, url, str(values.ref) || undefined);
        return { ok: true, command, message: `已添加市场源 ${name}`, data: entry };
      }
      if (sub === "remove") {
        const name = need(args, 1, "市场源名称");
        removeCatalog(name);
        return { ok: true, command, message: `已移除市场源 ${name}` };
      }
      if (sub === "list") {
        return { ok: true, command, data: loadCatalogs() };
      }
      if (sub === "fetch") {
        const name = need(args, 1, "市场源名称");
        const entry = loadCatalogs().find((c) => c.name === name);
        if (!entry) throw new UsageError(`市场源不存在：${name}`);
        const m = fetchCatalog(entry);
        return { ok: true, command, message: `已拉取 ${name}`, data: { packages: m.packages.length } };
      }
      if (sub === "add-local") {
        const name = need(args, 1, "源名称");
        const dir = path.resolve(need(args, 2, "本地目录"));
        const result = scanLocalDir(dir, {
          include: str(values.include) || undefined,
          exclude: str(values.exclude) || undefined,
        });
        fs.mkdirSync(paths.catalogFiles(), { recursive: true });
        const file = path.join(paths.catalogFiles(), `${name}.json`);
        writeJson(file, result.manifest);
        const catalogs = loadCatalogs();
        const existing = catalogs.find((c) => c.name === name);
        const entry: CatalogEntry = existing ?? {
          name, url: file, type: "local", addedAt: new Date().toISOString(),
        };
        entry.url = file;
        entry.type = "local";
        entry.lastFetched = new Date().toISOString();
        if (!existing) catalogs.push(entry);
        saveCatalogs(catalogs);
        saveCatalogManifest(name, result.manifest);
        return {
          ok: true,
          command,
          message: `已扫描本地目录 ${dir}：${result.manifest.packages.length} 个项目，注册为 ${name}`,
          data: { file, packages: result.manifest.packages.map((p) => ({ name: p.name, source: p.source.url })) },
        };
      }
      if (sub === "import") {
        const name = need(args, 1, "源名称");
        const file = path.resolve(need(args, 2, "catalog.json 文件路径"));
        if (!fs.existsSync(file)) throw new UsageError(`文件不存在：${file}`);
        fs.mkdirSync(paths.catalogFiles(), { recursive: true });
        const dst = path.join(paths.catalogFiles(), `${name}.json`);
        fs.copyFileSync(file, dst);
        const catalogs = loadCatalogs();
        const existing = catalogs.find((c) => c.name === name);
        if (existing) {
          existing.url = dst;
          existing.type = "local";
          existing.lastFetched = undefined;
        } else {
          catalogs.push({
            name,
            url: dst,
            type: "local",
            addedAt: new Date().toISOString(),
          });
        }
        saveCatalogs(catalogs);
        const m = fetchCatalog(catalogs.find((c) => c.name === name)!);
        return {
          ok: true,
          command,
          message: `已导入本地市场源 ${name}，${m.packages.length} 个包`,
          data: { file: dst, packages: m.packages.length },
        };
      }
      if (sub === "scan") {
        const url = need(args, 1, "GitHub 组织 URL（如 https://github.com/nico-buddy）");
        const providerRaw = str(values.provider);
        const result = await scanOrg(url, {
          branch: str(values.branch) || undefined,
          include: str(values.include) || undefined,
          exclude: str(values.exclude) || undefined,
          provider: providerRaw === "github" || providerRaw === "gitlab" ? providerRaw : undefined,
        });
        const outFile = str(values.out);
        if (outFile) {
          const p = path.resolve(outFile);
          writeJson(p, result.manifest);
          return {
            ok: true,
            command,
            message: `已扫描 ${result.source}：${result.manifest.packages.length} 个包 -> ${p}`,
            data: result,
          };
        }
        return {
          ok: true,
          command,
          message: `已扫描 ${result.source}：${result.manifest.packages.length} 个包`,
          data: result,
        };
      }
      throw new UsageError(`未知 catalog 子命令：${sub}`);
    }

    case "list": {
      const pkgs = listPackages(args[0]);
      return {
        ok: true,
        command,
        data: pkgs.map((p) => ({
          name: p.name,
          version: p.version,
          catalog: p.catalog,
          description: p.description,
          bin: p.cli?.bin,
          skill: p.playbook?.skill,
        })),
      };
    }

    case "search": {
      const kw = need(args, 0, "关键词").toLowerCase();
      const pkgs = listPackages().filter((p) =>
        [p.name, p.description ?? "", p.cli?.bin ?? "", p.playbook?.skill ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(kw)
      );
      return {
        ok: true,
        command,
        data: pkgs.map((p) => ({ name: p.name, version: p.version, catalog: p.catalog })),
      };
    }

    case "install": {
      const ref = need(args, 0, "包名");
      const result = installPackage(ref, (baseDir, skill) => {
        // 新模型：产品文件替换，用户场景在 skill 目录的 scenarios/ 里原地保留
        buildSkill(baseDir, skill);
      });
      return { ok: true, command, message: `已安装 ${result.name}@${result.version}`, data: result };
    }

    case "update": {
      const name = need(args, 0, "包名");
      const result = updatePackage(name, (baseDir, skill) => {
        buildSkill(baseDir, skill);
      });
      const changed = result.from !== result.to;
      return {
        ok: true,
        command,
        message: changed ? `${name} 已更新 ${result.from.slice(0, 7)} -> ${result.to.slice(0, 7)}` : `${name} 已是最新`,
        data: result,
      };
    }

    case "uninstall": {
      const name = need(args, 0, "包名");
      const result = uninstallPackage(name);
      return {
        ok: true,
        command,
        message: `已卸载 ${name}${result.scenariosBackup ? `（场景已备份到 ${result.scenariosBackup}）` : ""}${result.overlayKept ? "（overlay 已保留）" : ""}`,
        data: result,
      };
    }

    case "status": {
      return { ok: true, command, data: Object.values(loadState().packages) };
    }

    case "build": {
      const dir = path.resolve(need(args, 0, "项目目录"));
      const result = buildFromProject(dir);
      return {
        ok: true,
        command,
        message: `已合成 ${result.skill} -> ${result.outDir}`,
        data: result,
      };
    }

    case "check": {
      const dir = path.resolve(need(args, 0, "项目目录"));
      const result = buildFromProject(dir, { checkOnly: true });
      const errs = result.issues.filter((i) => i.level === "error");
      return {
        ok: errs.length === 0,
        command,
        message: errs.length === 0 ? "校验通过" : `校验失败：${errs.length} 个错误`,
        data: result,
        exitCode: errs.length === 0 ? 0 : 5,
      };
    }

    case "scenario": {
      const sub = need(args, 0, "scenario 子命令");
      if (sub === "init") {
        const dir = path.resolve(need(args, 1, "项目目录或 skill 目录"));
        // 传项目目录 -> 初始化项目 base 里的模板；传 skill 目录 -> 直接初始化运行时场景目录
        let target = dir;
        let label = path.basename(dir);
        if (fs.existsSync(path.join(dir, "buddy-kit.config.json"))) {
          const cfg = loadProjectConfig(dir);
          target = path.resolve(dir, cfg.playbook?.base ?? "skills/base");
          label = cfg.playbook?.skill ?? cfg.name;
        }
        const info = initScenarioDir(target, label);
        return {
          ok: true,
          command,
          message: `场景目录：${info.dir}`,
          data: { dir: info.dir, files: info.files, discoveryBlock: DISCOVERY_BLOCK },
        };
      }
      if (sub === "path" || sub === "list") {
        const name = need(args, 1, "包名");
        const installed = findInstalled(name);
        if (!installed?.skillPath) throw new UsageError(`包未安装或无 skill：${name}`);
        const info = listScenarios(installed.skillPath);
        return { ok: true, command, data: info };
      }
      throw new UsageError(`未知 scenario 子命令：${sub}`);
    }

    case "overlay": {
      const sub = need(args, 0, "overlay 子命令");
      if (sub === "init") {
        const dir = path.resolve(need(args, 1, "项目目录"));
        const cfg = loadProjectConfig(dir);
        if (!cfg.playbook?.base) throw new UsageError("项目未配置 playbook.base");
        const ids = baseAnchorIds(path.resolve(dir, cfg.playbook.base));
        const file = initOverlay(paths.overlayDir(cfg.name), ids);
        return { ok: true, command, message: `overlay 模板：${file}`, data: { file, anchors: ids } };
      }
      if (sub === "path") {
        const name = need(args, 1, "包名");
        return { ok: true, command, data: { path: paths.overlayDir(name) } };
      }
      throw new UsageError(`未知 overlay 子命令：${sub}`);
    }

    case "publish": {
      const dir = path.resolve(need(args, 0, "项目目录"));
      const cfg = loadProjectConfig(dir);
      const out = path.resolve(str(values.out, path.join(dir, "dist", "plugin")));
      const targetsRaw = str(values.target);
      const targets: Target[] = targetsRaw
        ? (targetsRaw.split(",").map((t) => t.trim()) as Target[])
        : resolveTargets(cfg);
      const results = [];
      for (const t of targets) {
        if (!(t in TARGETS)) throw new UsageError(`未知目标格式：${t}`);
        results.push(buildPublishPackage(dir, cfg, t, out));
      }
      return {
        ok: true,
        command,
        message: `已生成 ${results.length} 个 plugin 包 -> ${out}`,
        data: results.map((r) => ({
          target: r.target,
          outDir: r.outDir,
          manifest: path.relative(out, r.manifestPath).replace(/\\/g, "/"),
          files: r.files.length,
          warnings: r.warnings,
        })),
      };
    }

    case "doctor": {
      const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
      checks.push({ name: "layout", ok: fs.existsSync(paths.root()), detail: paths.root() });
      const git = run("git", ["--version"]);
      checks.push({ name: "git", ok: git.ok, detail: git.stdout.trim() });
      const node = run(process.execPath, ["--version"]);
      checks.push({ name: "node", ok: node.ok, detail: node.stdout.trim() });
      const npm = run("npm", ["--version"]);
      checks.push({ name: "npm", ok: npm.ok, detail: (npm.stdout || npm.stderr).trim() });
      const catalogs = loadCatalogs();
      checks.push({ name: "catalogs", ok: true, detail: `${catalogs.length} 个源` });
      const state = loadState();
      checks.push({ name: "installed", ok: true, detail: `${Object.keys(state.packages).length} 个包` });
      const healthy = checks.every((c) => c.ok);
      return { ok: healthy, command, message: healthy ? "全部正常" : "部分检查失败", data: checks };
    }

    case "resolve": {
      const ref = need(args, 0, "包名");
      const { pkg, catalog } = resolvePackage(ref);
      return { ok: true, command, data: { pkg, catalog: catalog.name } };
    }

    default:
      throw new UsageError(`未知命令：${command}。运行 buddy-kit --help 查看用法。`);
  }
}

async function main(): Promise<void> {
  const started = Date.now();
  let command = "buddy-kit";
  try {
    // 从原始 argv 里取命令名用于错误信封
    const idx = process.argv.slice(2).findIndex((a) => !a.startsWith("-"));
    command = idx >= 0 ? process.argv.slice(2)[idx] : "buddy-kit";
    const result = await dispatch(process.argv.slice(2));
    const payload = { ...result, durationMs: Date.now() - started };
    if (result.data !== undefined || result.message) render(payload);
    if (result.warnings) for (const w of result.warnings) process.stderr.write(`warning: ${w}\n`);
    process.exitCode = result.exitCode ?? (result.ok ? 0 : 1);
  } catch (err) {
    const code = errorCodeFor(err);
    const payload = {
      ok: false,
      command,
      code,
      reason: describeError(err),
      durationMs: Date.now() - started,
    };
    render(payload);
    process.exitCode = exitCodeFor(err);
  }
}

void main();
