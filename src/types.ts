/** 叠加操作类型 */
export type OverlayAction = "replace" | "append" | "prepend";

/** 文档中的一个锚点块 */
export interface Block {
  id: string;
  /** base 里的块没有 action；overlay 里的块有 */
  action?: OverlayAction;
  /** 开标签后到闭标签前的内容 */
  content: string;
  /** 开标签在原文中的起始位置 */
  openStart: number;
  /** 开标签结束（含 -->）后的位置 */
  openEnd: number;
  /** 闭标签起始位置 */
  closeStart: number;
  /** 闭标签结束（含 -->）后的位置 */
  closeEnd: number;
  /** 开标签所在的整行起始（用于替换时保留缩进） */
  lineStart: number;
  /** 闭标签所在整行的结束（含换行） */
  lineEnd: number;
}

/** 解析后的文档 */
export interface ParsedDoc {
  text: string;
  blocks: Block[];
}

/** 校验问题 */
export interface ValidationIssue {
  level: "error" | "warning";
  code: string;
  message: string;
  file?: string;
}

/** 泄露扫描规则 */
export interface LeakRule {
  name: string;
  pattern: string;
  level: "error" | "warning";
  description: string;
}

/** 单个 buddy 的项目配置（项目内，进 git） */
export interface ProjectConfig {
  /** 配置格式版本 */
  version: 1;
  /** 包名，market 中的唯一标识 */
  name: string;
  /** 版本 */
  version_string?: string;
  /** 描述 */
  description?: string;
  /** CLI 配置 */
  cli?: {
    /** 命令名，如 jirab */
    bin: string;
    /** 包根目录相对路径，默认 . */
    path?: string;
    /** 构建命令，默认 npm run build */
    buildCommand?: string;
    /** 安装命令，默认 npm link */
    installCommand?: string;
    /**
     * CI 预构建的单文件可执行程序，相对项目根目录。
     * 由 GitHub Action 用 esbuild 生成并放进 plugin 的 bin/ 目录。
     * 不填则不分发 CLI（skill 里需提示用户自行安装）。
     */
    bundle?: string;
  };
  /** playbook 配置 */
  playbook?: {
    /** skill 名，如 sls-query-playbook */
    skill: string;
    /** base 目录相对路径 */
    base: string;
    /** overlay 目录相对路径（项目内的模板，可选） */
    overlayTemplate?: string;
  };
  /** 发布目标格式 */
  targets?: Array<"workbuddy" | "claude-code" | "cursor" | "agent-plugin">;
  /** 自定义泄露扫描规则 */
  leakRules?: LeakRule[];
}

/** 市场源配置（本地 ~/.buddy-kit/catalogs.json） */
export interface CatalogEntry {
  name: string;
  url: string;
  /** git 引用的分支或 tag */
  ref?: string;
  /** local 表示源是 ~/.buddy-kit/catalog-files/<name>.json，不走 git */
  type?: "git" | "local";
  addedAt: string;
  lastFetched?: string;
}

/** 市场清单（market repo 内的 catalog.json） */
export interface CatalogManifest {
  version: 1;
  name: string;
  description?: string;
  packages: CatalogPackage[];
}

/** 市场中的一个包 */
export interface CatalogPackage {
  name: string;
  version: string;
  description?: string;
  source: {
    /** git=远程克隆；dir=本地目录（免 clone，直接安装） */
    type: "git" | "dir";
    url: string;
    ref?: string;
  };
  cli?: {
    bin: string;
    path?: string;
  };
  playbook?: {
    skill: string;
    base: string;
  };
  targets?: string[];
}

/** 已安装包记录 */
export interface InstalledPackage {
  name: string;
  version: string;
  catalog: string;
  commit: string;
  sourceUrl?: string;
  installPath: string;
  skillPath?: string;
  bin?: string;
  installedAt: string;
  updatedAt: string;
}

/** 本地状态 */
export interface LocalState {
  version: 2;
  packages: Record<string, InstalledPackage>;
}

/** 命令执行结果 */
export interface CommandResult {
  ok: boolean;
  command: string;
  message?: string;
  data?: unknown;
  warnings?: string[];
  exitCode?: number;
}
