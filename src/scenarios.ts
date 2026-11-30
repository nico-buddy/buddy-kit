import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 用户场景目录。
 *
 * 设计约定：
 * - SKILL.md 与 references/ 等是「产品文件」，由 buddy-kit 安装/更新时替换。
 * - scenarios/ 是「用户文件」，安装/更新/卸载都不删除、不覆盖。
 * - SKILL.md 只提示「有场景目录就看，没有就跳过」，不引用具体场景内容。
 *
 * 这样用户补充场景不需要改 SKILL.md，也就不存在覆盖与合并冲突。
 */
export const SCENARIO_DIR = "scenarios";
export const INDEX_FILE = "INDEX.md";

/** publish 允许随包分发的场景模板文件；其它文件一律视为用户数据，不进发布包 */
export const SCENARIO_TEMPLATE_FILES: readonly string[] = [INDEX_FILE, "README.md"];

/** SKILL.md 里用来提示场景发现机制的固定段落（base 作者可直接复制） */
export const DISCOVERY_BLOCK = `## 本地场景（可选）

本 skill 的 \`scenarios/\` 目录用于存放使用者自己的场景，安装和更新都不会覆盖它。

处理请求前：

1. 若 \`scenarios/INDEX.md\` 存在，读取它并按「触发条件」匹配当前问题；
2. 读取匹配到的场景文件，按其中的约定执行；
3. 目录不存在、索引为空或无匹配时，忽略本节，按上面的通用流程处理。

场景文件与通用说明不一致时，以场景文件为准——它更贴近使用者的实际环境。`;

/** 场景索引模板 */
export const INDEX_TEMPLATE = `# 本地场景索引

本文件是场景目录的入口。 SKILL.md 会在这里按「触发条件」匹配当前问题。

| 触发条件 | 场景文件 | 说明 |
|---|---|---|
| （示例：用户提供内网 Jira key） | \`example.md\` | 换成你自己的场景 |

## 怎么加场景

1. 在本目录新建 \`xxx.md\`，写清楚触发条件、执行步骤、注意事项；
2. 在上表登记一行；
3. 不需要改 SKILL.md，也不需要重新 build。

> 本目录由使用者维护。skill 更新时只替换产品文件（\`SKILL.md\` / \`references/\`），本目录原样保留。发布包里只有空模板，你自己写的场景不会被打包出去。`;

/** 场景目录说明模板 */
export const README_TEMPLATE = `# 场景目录

这里放你自己的使用场景。SKILL.md 是通用说明书，不要改它——改了下次更新就没了。

- \`INDEX.md\`：场景索引，SKILL.md 会先读它
- 其它 \`.md\`：具体场景

skill 更新只替换产品文件，不会删除或覆盖本目录里的文件。

发布包只带空模板，你在运行时目录写的内容不会被打包出去。`;

export interface ScenarioInfo {
  dir: string;
  indexFile: string;
  files: string[];
  exists: boolean;
}

export function scenarioDir(skillDir: string): string {
  return path.join(skillDir, SCENARIO_DIR);
}

/** 列出某 skill 的场景目录内容 */
export function listScenarios(skillDir: string): ScenarioInfo {
  const dir = scenarioDir(skillDir);
  const exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  const files: string[] = [];
  if (exists) {
    const walk = (d: string, rel = "") => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = path.join(rel, e.name).replace(/\\/g, "/");
        if (e.isDirectory()) walk(path.join(d, e.name), r);
        else if (e.name.endsWith(".md") || e.name.endsWith(".yaml") || e.name.endsWith(".json")) {
          files.push(r);
        }
      }
    };
    walk(dir);
  }
  return { dir, indexFile: path.join(dir, INDEX_FILE), files: files.sort(), exists };
}

/**
 * 初始化场景目录（幂等）。
 * 已存在的文件一律不覆盖——这里全是用户数据。
 */
export function initScenarioDir(skillDir: string, skillName = "skill"): ScenarioInfo {
  const dir = scenarioDir(skillDir);
  fs.mkdirSync(dir, { recursive: true });
  const index = path.join(dir, INDEX_FILE);
  const readme = path.join(dir, "README.md");
  if (!fs.existsSync(index)) {
    fs.writeFileSync(index, INDEX_TEMPLATE.replace("# 本地场景索引", `# ${skillName} · 本地场景索引`), "utf8");
  }
  if (!fs.existsSync(readme)) fs.writeFileSync(readme, README_TEMPLATE, "utf8");
  return listScenarios(skillDir);
}

/**
 * 把 outDir 下已有的 scenarios/ 暂存到临时目录，返回还原函数。
 *
 * 用于「先清空输出目录再复制产品文件」的场景：用户的场景数据先摘出来，
 * 产品文件写完后原样放回去。没有场景目录时返回空操作。
 */
export function snapshotScenarios(outDir: string): () => void {
  const src = scenarioDir(outDir);
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return () => {};

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-kit-scenarios-"));
  const saved = path.join(tmp, SCENARIO_DIR);
  fs.cpSync(src, saved, { recursive: true });

  return () => {
    try {
      const dst = scenarioDir(outDir);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(saved, dst, { recursive: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };
}

/** 从产品目录中剔除 scenarios/，得到该 skill 的场景根目录（用于备份） */
export function backupScenarios(skillDir: string, backupRoot: string, name: string): string | null {
  const src = scenarioDir(skillDir);
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return null;
  const dst = path.join(backupRoot, name);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
  return dst;
}
