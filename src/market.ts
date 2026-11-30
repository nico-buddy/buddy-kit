import fs from "node:fs";
import path from "node:path";
import {BuddyKitError, ConfigError, NotFoundError } from "./errors";
import { run, runOrThrow } from "./process";
import { backupScenarios } from "./scenarios";
import {
  findInstalled,
  loadCatalogManifest,
  loadCatalogs,
  loadState,
  paths,
  saveCatalogManifest,
  saveCatalogs,
  saveState,
} from "./state";
import type { CatalogEntry, CatalogManifest, CatalogPackage } from "./types";

/** 从 git 源拉取/更新 catalog manifest */
export function fetchCatalog(entry: CatalogEntry): CatalogManifest {
  // 本地 catalog 文件（由 catalog scan/import 生成），不走 git
  if (entry.type === "local") {
    const localFile = path.join(paths.catalogFiles(), `${entry.name}.json`);
    if (!fs.existsSync(localFile)) {
      throw new ConfigError(`本地 catalog 不存在：${localFile}`);
    }
    const raw = JSON.parse(fs.readFileSync(localFile, "utf8"));
    const manifest: CatalogManifest = {
      version: 1,
      name: raw.name ?? entry.name,
      description: raw.description,
      packages: (raw.packages ?? []).map((p: Record<string, unknown>) => normalizeCatalogPackage(p)),
    };
    saveCatalogManifest(entry.name, manifest);
    const catalogs = loadCatalogs();
    const idx = catalogs.findIndex((c) => c.name === entry.name);
    if (idx >= 0) {
      catalogs[idx].lastFetched = new Date().toISOString();
      saveCatalogs(catalogs);
    }
    return manifest;
  }

  const tmp = path.join(paths.cache(), "catalog-src", entry.name);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });

  if (!fs.existsSync(path.join(tmp, ".git"))) {
    runOrThrow("git", ["clone", "--depth", "1", entry.url, tmp], "GIT", {
      hint: `拉取市场源 ${entry.name}`,
    });
  } else {
    runOrThrow("git", ["fetch", "--depth", "1", "origin"], "GIT", { cwd: tmp });
    runOrThrow("git", ["reset", "--hard", "origin/HEAD"], "GIT", { cwd: tmp });
  }

  const candidates = [
    path.join(tmp, "catalog.json"),
    path.join(tmp, ".codebuddy-plugin", "marketplace.json"),
    path.join(tmp, ".claude-plugin", "marketplace.json"),
    path.join(tmp, ".cursor-plugin", "marketplace.json"),
  ];
  const manifestFile = candidates.find((f) => fs.existsSync(f));
  if (!manifestFile) {
    throw new ConfigError(
      `市场源 ${entry.name} 中找不到 catalog.json 或 marketplace.json（已尝试：${candidates.join(", ")}）`
    );
  }

  const raw = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  // 兼容各家 marketplace 格式：codebuddy 用 plugins[]，claude/cursor 用 plugins[]
  const manifest: CatalogManifest = {
    version: 1,
    name: raw.name ?? entry.name,
    description: raw.description,
    packages: (raw.packages ?? raw.plugins ?? []).map((p: Record<string, unknown>) =>
      normalizeCatalogPackage(p)
    ),
  };
  saveCatalogManifest(entry.name, manifest);

  const catalogs = loadCatalogs();
  const idx = catalogs.findIndex((c) => c.name === entry.name);
  if (idx >= 0) {
    catalogs[idx].lastFetched = new Date().toISOString();
    saveCatalogs(catalogs);
  }
  return manifest;
}

function normalizeCatalogPackage(p: Record<string, unknown>): CatalogPackage {
  const source = (p.source ?? {}) as Record<string, unknown>;
  const srcUrl = typeof source === "string" ? source : source.url;
  if (!p.name || !p.version) {
    throw new ConfigError(`市场包条目缺少 name/version：${JSON.stringify(p).slice(0, 200)}`);
  }
  return {
    name: String(p.name),
    version: String(p.version),
    description: p.description ? String(p.description) : undefined,
    source: {
      type: source.type === "dir" ? "dir" : "git",
      url: String(srcUrl ?? ""),
      ref: source.ref ? String(source.ref) : undefined,
    },
    cli: p.cli
      ? {
          bin: String((p.cli as Record<string, unknown>).bin ?? ""),
          path: (p.cli as Record<string, unknown>).path
            ? String((p.cli as Record<string, unknown>).path)
            : undefined,
        }
      : undefined,
    playbook: p.playbook
      ? {
          skill: String((p.playbook as Record<string, unknown>).skill ?? ""),
          base: String((p.playbook as Record<string, unknown>).base ?? ""),
        }
      : undefined,
    targets: Array.isArray(p.targets) ? p.targets.map(String) : undefined,
  };
}

/** 列出所有可用包 */
export function listPackages(catalogFilter?: string): Array<CatalogPackage & { catalog: string }> {
  const entries = loadCatalogs().filter((c) => !catalogFilter || c.name === catalogFilter);
  const out: Array<CatalogPackage & { catalog: string }> = [];
  for (const e of entries) {
    let manifest = loadCatalogManifest(e.name);
    if (!manifest) {
      try {
        manifest = fetchCatalog(e);
      } catch {
        continue;
      }
    }
    for (const p of manifest.packages) out.push({ ...p, catalog: e.name });
  }
  return out;
}

/** 按名字找包（可带 @catalog 后缀） */
export function resolvePackage(ref: string): { pkg: CatalogPackage; catalog: CatalogEntry } {
  const [name, catalogName] = ref.split("@");
  const entries = loadCatalogs().filter((c) => !catalogName || c.name === catalogName);
  for (const e of entries) {
    let manifest = loadCatalogManifest(e.name);
    if (!manifest) {
      try {
        manifest = fetchCatalog(e);
      } catch {
        continue;
      }
    }
    const pkg = manifest.packages.find((p) => p.name === name);
    if (pkg) return { pkg, catalog: e };
  }
  throw new NotFoundError(`市场上找不到包：${ref}`);
}

/** 安装：clone + npm link + overlay 模板 + build */
export function installPackage(
  ref: string,
  buildFn: (baseDir: string, skill: string) => void
): {
  name: string;
  version: string;
  commit: string;
  bin?: string;
  skillPath?: string;
  warnings: string[];
} {
  const { pkg } = resolvePackage(ref);
  if (!pkg.source.url) {
    throw new ConfigError(`包 ${pkg.name} 的 source.url 为空`);
  }

  const installed = findInstalled(pkg.name);
  if (installed) {
    throw new BuddyKitError("CONFIG", `包 ${pkg.name} 已安装（${installed.version}），请用 update`);
  }

  const warnings: string[] = [];
  const isDir = pkg.source.type === "dir";
  let versionDir: string;
  let commit: string;

  if (isDir) {
    // 本地目录源：免 clone，直接以源目录为工作区
    versionDir = path.resolve(pkg.source.url);
    if (!fs.existsSync(versionDir) || !fs.statSync(versionDir).isDirectory()) {
      throw new ConfigError(`本地包目录不存在：${versionDir}`);
    }
    const gitDir = run("git", ["rev-parse", "HEAD"], { cwd: versionDir });
    commit = gitDir.ok ? gitDir.stdout.trim() : "local";
    warnings.push(`本地目录源，跳过 clone；更新时直接读该目录`);
  } else {
    versionDir = paths.packageDir(pkg.name, pkg.version);
    fs.mkdirSync(path.dirname(versionDir), { recursive: true });
    if (!fs.existsSync(path.join(versionDir, ".git"))) {
      const args = ["clone", "--depth", "1"];
      if (pkg.source.ref && pkg.source.ref !== "HEAD") {
        args.push("--branch", pkg.source.ref);
      }
      args.push(pkg.source.url, versionDir);
      runOrThrow("git", args, "GIT", { hint: `克隆 ${pkg.name}` });
    }
    commit = runOrThrow("git", ["rev-parse", "HEAD"], "GIT", { cwd: versionDir }).stdout.trim();
  }

  // 安装 CLI
  if (pkg.cli?.bin) {
    const cliDir = path.join(versionDir, pkg.cli.path ?? ".");
    if (fs.existsSync(path.join(cliDir, "package.json"))) {
      runOrThrow("npm", ["install"], "NPM", { cwd: cliDir, hint: `安装 ${pkg.name} 依赖` });
      runOrThrow("npm", ["run", "build"], "NPM", { cwd: cliDir, hint: `构建 ${pkg.name}` });
      runOrThrow("npm", ["link"], "NPM", { cwd: cliDir, hint: `注册命令 ${pkg.cli.bin}` });
    } else {
      warnings.push(`包 ${pkg.name} 声明了 CLI ${pkg.cli.bin}，但找不到 package.json，跳过安装`);
    }
  }

  // 安装 playbook
  let skillPath: string | undefined;
  if (pkg.playbook?.skill && pkg.playbook.base) {
    const baseDir = path.join(versionDir, pkg.playbook.base);
    if (!fs.existsSync(baseDir)) {
      warnings.push(`包 ${pkg.name} 的 playbook base 不存在：${baseDir}`);
    } else {
      buildFn(baseDir, pkg.playbook.skill);
      skillPath = paths.skillDir(pkg.playbook.skill);
    }
  }

  // catalog 归属：从市场列表中反查
  const owner = listPackages().find((p) => p.name === pkg.name)?.catalog ?? "";
  const state = loadState();
  state.packages[pkg.name] = {
    name: pkg.name,
    version: pkg.version,
    catalog: owner,
    commit,
    sourceUrl: pkg.source.url,
    installPath: versionDir,
    skillPath,
    bin: pkg.cli?.bin,
    installedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  saveState(state);

  return {
    name: pkg.name,
    version: pkg.version,
    commit,
    bin: pkg.cli?.bin,
    skillPath,
    warnings,
  };
}

/** 更新：只刷新缓存的 base，overlay 绝不动 */
export function updatePackage(
  name: string,
  buildFn: (baseDir: string, skill: string) => void
): { name: string; from: string; to: string; warnings: string[] } {
  const installed = findInstalled(name);
  if (!installed) throw new NotFoundError(`包未安装：${name}`);

  const { pkg } = resolvePackage(`${name}${installed.catalog ? `@${installed.catalog}` : ""}`);
  const before = installed.commit;
  const warnings: string[] = [];
  let versionDir: string;
  let after: string;

  if (pkg.source.type === "dir") {
    // 本地目录源：不 fetch/reset，直接读当前目录状态
    versionDir = path.resolve(pkg.source.url);
    if (!fs.existsSync(versionDir) || !fs.statSync(versionDir).isDirectory()) {
      throw new ConfigError(`本地包目录不存在：${versionDir}`);
    }
    const head = run("git", ["rev-parse", "HEAD"], { cwd: versionDir });
    after = head.ok ? head.stdout.trim() : "local";
    warnings.push("本地目录源，无需 fetch");
  } else {
    versionDir = paths.packageDir(pkg.name, pkg.version);
    if (pkg.source.url) {
      runOrThrow("git", ["fetch", "--depth", "1", "origin"], "GIT", { cwd: versionDir });
      runOrThrow("git", ["reset", "--hard", "origin/HEAD"], "GIT", { cwd: versionDir });
    }
    after = runOrThrow("git", ["rev-parse", "HEAD"], "GIT", { cwd: versionDir }).stdout.trim();
  }

  if (pkg.cli?.bin) {
    const cliDir = path.join(versionDir, pkg.cli.path ?? ".");
    if (fs.existsSync(path.join(cliDir, "package.json"))) {
      runOrThrow("npm", ["run", "build"], "NPM", { cwd: cliDir });
    }
  }
  if (pkg.playbook?.skill && pkg.playbook.base) {
    const baseDir = path.join(versionDir, pkg.playbook.base);
    buildFn(baseDir, pkg.playbook.skill);
  } else {
    warnings.push("包无 playbook，跳过 skill 重建");
  }

  const state = loadState();
  state.packages[name].commit = after;
  state.packages[name].version = pkg.version;
  state.packages[name].updatedAt = new Date().toISOString();
  saveState(state);

  return { name, from: before, to: after, warnings };
}

/** 卸载：删包缓存与产品文件，用户场景先备份 */
export function uninstallPackage(name: string): {
  name: string;
  overlayKept: boolean;
  scenariosBackup?: string;
} {
  const installed = findInstalled(name);
  if (!installed) throw new NotFoundError(`包未安装：${name}`);

  const versionDir = paths.packageDir(installed.name, installed.version);
  if (fs.existsSync(versionDir)) fs.rmSync(versionDir, { recursive: true, force: true });

  let scenariosBackup: string | undefined;
  if (installed.skillPath && fs.existsSync(installed.skillPath)) {
    const backup = backupScenarios(installed.skillPath, paths.scenariosBackup(), name);
    if (backup) scenariosBackup = backup;
    fs.rmSync(installed.skillPath, { recursive: true, force: true });
  }
  if (installed.bin) {
    // npm unlink 失败不阻断
    try {
      runOrThrow("npm", ["unlink", "-g", installed.bin], "NPM", { hint: `注销命令 ${installed.bin}` });
    } catch {
      // ignore
    }
  }
  const state = loadState();
  delete state.packages[name];
  saveState(state);

  return { name, overlayKept: fs.existsSync(paths.overlayDir(name)), scenariosBackup };
}

/** 添加市场源 */
export function addCatalog(name: string, url: string, ref?: string): CatalogEntry {
  const catalogs = loadCatalogs();
  if (catalogs.some((c) => c.name === name)) {
    throw new ConfigError(`市场源已存在：${name}`);
  }
  const entry: CatalogEntry = { name, url, ref, addedAt: new Date().toISOString() };
  catalogs.push(entry);
  saveCatalogs(catalogs);
  return entry;
}

export function removeCatalog(name: string): void {
  const catalogs = loadCatalogs();
  const next = catalogs.filter((c) => c.name !== name);
  if (next.length === catalogs.length) throw new NotFoundError(`市场源不存在：${name}`);
  saveCatalogs(next);
}
