import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ConfigError } from "./errors";
import type {
  CatalogEntry,
  CatalogManifest,
  InstalledPackage,
  LocalState,
  ProjectConfig,
} from "./types";

/** ~/.buddy-kit 根目录，可用 BUDDY_KIT_HOME 覆盖 */
export function home(): string {
  return process.env.BUDDY_KIT_HOME
    ? path.resolve(process.env.BUDDY_KIT_HOME)
    : path.join(os.homedir(), ".buddy-kit");
}

export const paths = {
  root: () => home(),
  catalogs: () => path.join(home(), "catalogs.json"),
  installed: () => path.join(home(), "installed.json"),
  packages: () => path.join(home(), "packages"),
  overlays: () => path.join(home(), "overlays"),
  scenariosBackup: () => path.join(home(), "scenarios-backup"),
  cache: () => path.join(home(), "cache"),
  catalogCache: (name: string) => path.join(home(), "cache", "catalogs", `${name}.json`),
  catalogFiles: () => path.join(home(), "catalog-files"),
  packageDir: (name: string, version: string) =>
    path.join(home(), "packages", name, version),
  overlayDir: (name: string) => path.join(home(), "overlays", name),
  skillDir: (skill: string) => path.join(os.homedir(), ".agents", "skills", skill),
};

/** 确保目录骨架存在 */
export function ensureLayout(): void {
  for (const dir of [paths.root(), paths.packages(), paths.overlays(), paths.cache(), path.join(paths.cache(), "catalogs"), paths.catalogFiles()]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(paths.catalogs())) {
    writeJson(paths.catalogs(), [] as CatalogEntry[]);
  }
  if (!fs.existsSync(paths.installed())) {
    writeJson(paths.installed(), { version: 2, packages: {} } satisfies LocalState);
  }
}

export function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function readJson<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (err) {
    throw new ConfigError(`JSON 解析失败：${file}（${err instanceof Error ? err.message : String(err)}）`);
  }
}

export function loadCatalogs(): CatalogEntry[] {
  ensureLayout();
  return readJson<CatalogEntry[]>(paths.catalogs(), []);
}

export function saveCatalogs(catalogs: CatalogEntry[]): void {
  writeJson(paths.catalogs(), catalogs);
}

export function loadState(): LocalState {
  ensureLayout();
  return readJson<LocalState>(paths.installed(), { version: 2, packages: {} });
}

export function saveState(state: LocalState): void {
  writeJson(paths.installed(), state);
}

export function loadCatalogManifest(catalogName: string): CatalogManifest | null {
  const file = paths.catalogCache(catalogName);
  if (!fs.existsSync(file)) return null;
  return readJson<CatalogManifest | null>(file, null);
}

export function saveCatalogManifest(catalogName: string, manifest: CatalogManifest): void {
  writeJson(paths.catalogCache(catalogName), manifest);
}

/** 从项目目录加载 buddy-kit.config.json */
export function loadProjectConfig(dir: string): ProjectConfig {
  const file = path.join(dir, "buddy-kit.config.json");
  if (!fs.existsSync(file)) {
    throw new ConfigError(`找不到 buddy-kit.config.json：${file}`);
  }
  const cfg = readJson<ProjectConfig>(file, {} as ProjectConfig);
  if (cfg.version !== 1) {
    throw new ConfigError(`不支持的配置版本：${cfg.version}（期望 1）`);
  }
  if (!cfg.name) throw new ConfigError("配置缺少 name 字段");
  return cfg;
}

/** 查找已安装包 */
export function findInstalled(name: string): InstalledPackage | undefined {
  return loadState().packages[name];
}
