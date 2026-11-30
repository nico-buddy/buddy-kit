import { ConfigError, BuddyKitError } from "./errors";
import type { CatalogManifest, CatalogPackage } from "./types";

/**
 * 组织扫描：列出组织/组下所有仓库 -> 读元数据 -> 生成 catalog.json。
 * 支持 GitHub（含 github.com）与 GitLab（含自托管内网实例）。
 */

export interface ScanOptions {
  /** token，不传则按 provider 读 GITHUB_TOKEN / GITLAB_TOKEN */
  token?: string;
  /** 分支，默认 main（失败自动试 master） */
  branch?: string;
  /** 只扫描名字匹配的仓库（正则字符串） */
  include?: string;
  /** 跳过名字匹配的仓库（正则字符串） */
  exclude?: string;
  /** 包含 fork，默认跳过 */
  includeForks?: boolean;
  /** 强制指定 provider（URL 无法自动识别时） */
  provider?: "github" | "gitlab";
}

export interface ScanResult {
  manifest: CatalogManifest;
  scanned: number;
  included: string[];
  skipped: Array<{ repo: string; reason: string }>;
  source: string;
  provider?: "github" | "gitlab";
}

interface Repo {
  name: string;
  webUrl: string;
  description: string | null;
  defaultBranch: string;
  fork: boolean;
  /** provider 内部用的标识（GitHub owner/repo 或 GitLab numeric id / path） */
  key: string;
}

type Provider = "github" | "gitlab";

interface ProviderSpec {
  provider: Provider;
  /** 组织标识（GitHub owner 或 GitLab group path） */
  org: string;
  /** API base，GitHub 固定，GitLab 按 host 推导 */
  apiBase: string;
  /** token */
  token?: string;
  /** 展示用源 URL */
  sourceUrl: string;
}

/** 从 URL 识别 provider 与组织，支持自托管 GitLab */
export function detectProvider(input: string, forced?: Provider): ProviderSpec {
  const s = input.trim().replace(/\.git\/?$/, "").replace(/\/$/, "");

  if (forced) {
    const parsed = parseForced(s, forced);
    if (parsed) return parsed;
  }

  // github.com/<owner>
  const gh = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com[/:]([^/]+)\/?$/i);
  if (gh) {
    return {
      provider: "github",
      org: gh[1],
      apiBase: "https://api.github.com",
      token: process.env.GITHUB_TOKEN,
      sourceUrl: `https://github.com/${gh[1]}`,
    };
  }

  // gitlab.com/<group> 或 自托管 gitlab host/<group>（可含子组路径）
  const gl = s.match(/^(https?:\/\/[^/]+)\/(.+)$/i);
  if (gl) {
    const host = gl[1];
    // 明显的 GitHub host 但没有 owner 结构，走 GitHub
    if (/github\.com/i.test(host)) {
      return {
        provider: "github",
        org: gl[2].split("/")[0],
        apiBase: "https://api.github.com",
        token: process.env.GITHUB_TOKEN,
        sourceUrl: `https://github.com/${gl[2].split("/")[0]}`,
      };
    }
    return {
      provider: "gitlab",
      org: gl[2],
      apiBase: `${host}/api/v4`,
      token: process.env.GITLAB_TOKEN,
      sourceUrl: `${host}/${gl[2]}`,
    };
  }

  // 裸名字：默认 GitHub，可用 --provider gitlab 强制
  if (/^[^/\s]+$/.test(s)) {
    return {
      provider: forced ?? "github",
      org: s,
      apiBase: forced === "gitlab" ? `${process.env.GITLAB_HOST ?? "https://gitlab.com"}/api/v4` : "https://api.github.com",
      token: forced === "gitlab" ? process.env.GITLAB_TOKEN : process.env.GITHUB_TOKEN,
      sourceUrl: `${forced === "gitlab" ? process.env.GITLAB_HOST ?? "https://gitlab.com" : "https://github.com"}/${s}`,
    };
  }

  throw new ConfigError(
    `无法从 "${input}" 识别组织。示例：https://github.com/nico-buddy、https://gitlab.mycorp.com/dev-tools`
  );
}

function parseForced(s: string, forced: Provider): ProviderSpec | null {
  if (forced === "github") {
    const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com[/:]([^/]+)$/i) ?? s.match(/^([^/\s]+)$/);
    if (!m) return null;
    return {
      provider: "github",
      org: m[1],
      apiBase: "https://api.github.com",
      token: process.env.GITHUB_TOKEN,
      sourceUrl: `https://github.com/${m[1]}`,
    };
  }
  const m = s.match(/^(https?:\/\/[^/]+)\/(.+)$/i) ?? s.match(/^([^/\s]+)$/);
  if (!m) return null;
  if (m.length === 2 && !m[1].startsWith("http")) {
    const host = process.env.GITLAB_HOST ?? "https://gitlab.com";
    return { provider: "gitlab", org: m[1], apiBase: `${host}/api/v4`, token: process.env.GITLAB_TOKEN, sourceUrl: `${host}/${m[1]}` };
  }
  return {
    provider: "gitlab",
    org: m[2],
    apiBase: `${m[1]}/api/v4`,
    token: process.env.GITLAB_TOKEN,
    sourceUrl: `${m[1]}/${m[2]}`,
  };
}

async function api<T>(url: string, spec: ProviderSpec): Promise<{ data: T; remaining: number }> {
  const h: Record<string, string> = { "User-Agent": "buddy-kit", Accept: "application/json" };
  if (spec.token) {
    if (spec.provider === "github") h.Authorization = `Bearer ${spec.token}`;
    else h["PRIVATE-TOKEN"] = spec.token;
  }
  let res: Response;
  try {
    res = await fetch(url, { headers: h });
  } catch (err) {
    throw new BuddyKitError("NETWORK", `API 请求失败：${url}（${err instanceof Error ? err.message : String(err)}）`);
  }
  const remaining = Number(res.headers.get("x-ratelimit-remaining") ?? res.headers.get("ratelimit-remaining") ?? -1);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403) {
      const varName = spec.provider === "github" ? "GITHUB_TOKEN" : "GITLAB_TOKEN";
      throw new BuddyKitError(
        "NETWORK",
        `${spec.provider} API ${res.status}（可能 token 无效、权限不足或限流）：${url}\n设置 ${varName} 后重试。\n${body.slice(0, 300)}`
      );
    }
    throw new BuddyKitError("NETWORK", `${spec.provider} API ${res.status}：${url}\n${body.slice(0, 300)}`);
  }
  return { data: (await res.json()) as T, remaining };
}

/** 读取仓库里的 JSON 文件，不存在返回 null */
async function readJsonFile(repo: Repo, file: string, branch: string, spec: ProviderSpec): Promise<Record<string, unknown> | null> {
  const branches = branch === "main" ? ["main", "master"] : [branch];
  for (const b of branches) {
    const url =
      spec.provider === "github"
        ? `${spec.apiBase}/repos/${repo.key}/contents/${file}?ref=${encodeURIComponent(b)}`
        : `${spec.apiBase}/projects/${encodeURIComponent(repo.key)}/repository/files/${encodeURIComponent(file)}/raw?ref=${encodeURIComponent(b)}`;
    try {
      let raw: string;
      if (spec.provider === "github") {
        const { data } = await api<{ content?: string; encoding?: string }>(url, spec);
        if (!data.content) continue;
        const enc = (data.encoding ?? "base64") as BufferEncoding;
        raw = Buffer.from(data.content as string, enc).toString("utf8");
      } else {
        // GitLab raw 端点直接返回文件内容，不是 JSON 包装
        let textRes: Response;
        const h: Record<string, string> = { "User-Agent": "buddy-kit" };
        if (spec.token) h["PRIVATE-TOKEN"] = spec.token;
        try {
          textRes = await fetch(url, { headers: h });
        } catch (err) {
          throw new BuddyKitError("NETWORK", `读取文件失败：${url}（${err instanceof Error ? err.message : String(err)}）`);
        }
        if (textRes.status === 404) continue;
        if (!textRes.ok) throw new BuddyKitError("NETWORK", `GitLab 读取文件 ${textRes.status}：${url}`);
        raw = await textRes.text();
      }
      return JSON.parse(raw) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof BuddyKitError && /API 404|读取文件 404/.test(err.message)) continue;
      throw err;
    }
  }
  return null;
}

/** 列出组织下所有仓库 */
async function listRepos(spec: ProviderSpec, includeForks: boolean): Promise<Repo[]> {
  const out: Repo[] = [];
  for (let page = 1; page <= 20; page++) {
    const url =
      spec.provider === "github"
        ? `${spec.apiBase}/users/${encodeURIComponent(spec.org)}/repos?per_page=100&page=${page}&type=owner`
        : `${spec.apiBase}/groups/${encodeURIComponent(spec.org)}/projects?per_page=100&page=${page}&include_subgroups=true&with_merge_requests_enabled=false`;
    const { data } = await api<unknown[]>(url, spec);
    if (!Array.isArray(data) || data.length === 0) break;

    for (const item of data) {
      const p = item as Record<string, unknown>;
      if (spec.provider === "github") {
        if (p.private && !spec.token) continue;
        if (p.fork && !includeForks) continue;
        out.push({
          name: String(p.name),
          webUrl: String(p.html_url),
          description: p.description ? String(p.description) : null,
          defaultBranch: String(p.default_branch ?? "main"),
          fork: Boolean(p.fork),
          key: `${spec.org}/${String(p.name)}`,
        });
      } else {
        if (p.archived) continue;
        if (p.forked_from_project && !includeForks) continue;
        out.push({
          name: String(p.name),
          webUrl: String(p.web_url),
          description: p.description ? String(p.description) : null,
          defaultBranch: String(p.default_branch ?? "main"),
          fork: Boolean(p.forked_from_project),
          key: String(p.path_with_namespace ?? p.id),
        });
      }
    }
    if (data.length < 100) break;
  }
  return out;
}

function fromBuddyKitConfig(raw: Record<string, unknown>, repo: Repo): CatalogPackage {
  const cli = (raw.cli ?? {}) as Record<string, unknown>;
  const playbook = (raw.playbook ?? {}) as Record<string, unknown>;
  return {
    name: String(raw.name ?? repo.name.replace(/-buddy$/, "")),
    version: String(raw.version_string ?? raw.version ?? "0.1.0"),
    description: raw.description ? String(raw.description) : repo.description ?? undefined,
    source: { type: "git", url: repo.webUrl, ref: repo.defaultBranch },
    cli: cli.bin ? { bin: String(cli.bin), path: cli.path ? String(cli.path) : undefined } : undefined,
    playbook: playbook.skill
      ? { skill: String(playbook.skill), base: String(playbook.base ?? "skills/base") }
      : undefined,
    targets: Array.isArray(raw.targets) ? raw.targets.map(String) : undefined,
  };
}

function fromPackageJson(raw: Record<string, unknown>, repo: Repo): CatalogPackage | null {
  const bin = raw.bin as Record<string, string> | string | undefined;
  let binName: string | undefined;
  if (typeof bin === "string") binName = bin;
  else if (bin && typeof bin === "object") binName = Object.keys(bin)[0];
  if (!binName) return null;
  return {
    name: repo.name.replace(/-buddy$/, ""),
    version: String(raw.version ?? "0.1.0"),
    description: raw.description ? String(raw.description) : repo.description ?? undefined,
    source: { type: "git", url: repo.webUrl, ref: repo.defaultBranch },
    cli: { bin: binName, path: "." },
  };
}

/** 扫描组织，生成 catalog manifest */
export async function scanOrg(url: string, options: ScanOptions = {}): Promise<ScanResult> {
  const spec = detectProvider(url, options.provider);
  if (options.token) spec.token = options.token;
  const branch = options.branch ?? "main";
  const includeRe = options.include ? new RegExp(options.include, "i") : null;
  const excludeRe = options.exclude ? new RegExp(options.exclude, "i") : null;

  const repos = await listRepos(spec, Boolean(options.includeForks));
  const manifest: CatalogManifest = {
    version: 1,
    name: `${spec.org.replace(/[/:]/g, "-")}-buddy-market`,
    description: `Auto-scanned from ${spec.sourceUrl}`,
    packages: [],
  };
  const included: string[] = [];
  const skipped: Array<{ repo: string; reason: string }> = [];

  for (const repo of repos) {
    if (includeRe && !includeRe.test(repo.name)) continue;
    if (excludeRe && excludeRe.test(repo.name)) continue;
    try {
      const cfg = await readJsonFile(repo, "buddy-kit.config.json", branch, spec);
      if (cfg) {
        manifest.packages.push(fromBuddyKitConfig(cfg, repo));
        included.push(repo.name);
        continue;
      }
      const pkg = await readJsonFile(repo, "package.json", branch, spec);
      const entry = pkg ? fromPackageJson(pkg, repo) : null;
      if (entry) {
        manifest.packages.push(entry);
        included.push(repo.name);
      } else {
        skipped.push({ repo: repo.name, reason: "无 buddy-kit.config.json，且 package.json 无 bin" });
      }
    } catch (err) {
      skipped.push({ repo: repo.name, reason: err instanceof Error ? err.message.slice(0, 120) : String(err) });
    }
  }

  manifest.packages.sort((a, b) => a.name.localeCompare(b.name));
  return {
    manifest,
    scanned: repos.length,
    included,
    skipped,
    source: spec.sourceUrl,
    provider: spec.provider,
  };
}

/** 兼容旧名 */
export const scanGithubOrg = scanOrg;

/**
 * 扫描本地目录下的 buddy 项目（每个子目录含 buddy-kit.config.json）。
 * 生成的 source.type = dir，install 时免 clone 直接用本地路径。
 */
export function scanLocalDir(
  dir: string,
  options: { include?: string; exclude?: string } = {}
): ScanResult {
  const fs = require("node:fs") as typeof import("node:fs");
  const nodePath = require("node:path") as typeof import("node:path");
  const abs = nodePath.resolve(dir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new ConfigError(`本地目录不存在：${abs}`);
  }
  const includeRe = options.include ? new RegExp(options.include, "i") : null;
  const excludeRe = options.exclude ? new RegExp(options.exclude, "i") : null;

  const manifest: CatalogManifest = {
    version: 1,
    name: `${nodePath.basename(abs)}-local-market`,
    description: `Local buddy projects from ${abs}`,
    packages: [],
  };
  const included: string[] = [];
  const skipped: Array<{ repo: string; reason: string }> = [];

  const entries = fs.readdirSync(abs, { withFileTypes: true });
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const name = e.name;
    if (includeRe && !includeRe.test(name)) continue;
    if (excludeRe && excludeRe.test(name)) continue;
    const cfgFile = nodePath.join(abs, name, "buddy-kit.config.json");
    if (!fs.existsSync(cfgFile)) {
      skipped.push({ repo: name, reason: "无 buddy-kit.config.json" });
      continue;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(cfgFile, "utf8")) as Record<string, unknown>;
      const pkg = fromBuddyKitConfig(raw, {
        name,
        webUrl: nodePath.join(abs, name),
        description: raw.description ? String(raw.description) : null,
        defaultBranch: "local",
        fork: false,
        key: name,
      });
      pkg.source = { type: "dir", url: nodePath.join(abs, name) };
      manifest.packages.push(pkg);
      included.push(name);
    } catch (err) {
      skipped.push({ repo: name, reason: err instanceof Error ? err.message.slice(0, 120) : String(err) });
    }
  }

  manifest.packages.sort((a, b) => a.name.localeCompare(b.name));
  return { manifest, scanned: entries.length, included, skipped, source: abs };
}
