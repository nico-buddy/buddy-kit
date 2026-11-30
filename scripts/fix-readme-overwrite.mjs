#!/usr/bin/env node
// 修复 add-plugin-readme.mjs 的副作用：它把 README.md 整体写成了 README.zh-CN.md 内容，
// 覆盖了 confluence/sls 原有的英文版，以及其它项目 README.md 的独有内容。
// 做法：从 HEAD~1 恢复父提交 README.md，再只追加 plugin 章节（按原文档语言选择中/英）。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const TOOLS = "D:/workspace/tools";
// 父提交有 README.md 的 7 个项目；英文原版 2 个，中文原版 5 个。
const RESTORE = [
  { dir: "confluenceBuddy", lang: "en" },
  { dir: "emailBuddy", lang: "zh" },
  { dir: "kafkaBuddy", lang: "zh" },
  { dir: "qiyuBuddy", lang: "zh" },
  { dir: "slsBuddy", lang: "en" },
  { dir: "flowBuddy", lang: "zh" },
];

function zhSection(p) {
  return `

## 作为 Plugin 安装（AI agent 推荐）

CLI \`${p.bin}\` 随 plugin 包一起分发在插件根目录 \`bin/\`，插件启用后自动进入 PATH，无需 \`npm link\`。同时附带 \`${p.skill}\` skill，让 agent 知道在什么场景用哪个命令。

发布包由 GitHub Actions 构建（tag \`v*\` 或手动触发 CI），四种格式同时产出：

| 目标 | Manifest 位置 |
|---|---|
| WorkBuddy / CodeBuddy | \`.codebuddy-plugin/plugin.json\` |
| Claude Code | \`.claude-plugin/plugin.json\` |
| Cursor | \`.cursor-plugin/plugin.json\` |
| Agent Plugins 开放标准 | 根目录 \`plugin.json\` |

CI 只上传构建产物 artifact（\`buddy-plugin-packages\`），不推送市场仓库。想随更新保留自己的场景，请用 buddy-kit 安装：

\`\`\`bash
npm install -g github:nico-buddy/buddy-kit
buddy-kit catalog add gh https://github.com/nico-buddy --scan
buddy-kit install ${p.name}@gh
buddy-kit scenario path ${p.name}   # 查看可写的场景目录
\`\`\`

skill 的 \`scenarios/\` 目录归使用者所有：新建 \`xxx.md\` 并在 \`INDEX.md\` 登记触发条件即可，无需改 \`SKILL.md\`，安装/更新也不会覆盖它。发布包只带空模板，你本地写的场景不会被打包出去。
`;
}

function enSection(p) {
  return `

## Install as a Plugin (for AI agents)

The \`${p.bin}\` CLI ships inside the plugin's root \`bin/\` directory and is added to PATH automatically when the plugin is enabled — no \`npm link\` needed. The \`${p.skill}\` skill is bundled too, so the agent knows which command to use for each scenario.

Plugin packages are built by GitHub Actions (on \`v*\` tags or manual dispatch) in four formats:

| Target | Manifest |
|---|---|
| WorkBuddy / CodeBuddy | \`.codebuddy-plugin/plugin.json\` |
| Claude Code | \`.claude-plugin/plugin.json\` |
| Cursor | \`.cursor-plugin/plugin.json\` |
| Agent Plugins open standard | \`plugin.json\` at root |

CI only uploads build artifacts (\`buddy-plugin-packages\`); it does not push to a marketplace repo. To keep your own scenarios across updates, install via buddy-kit:

\`\`\`bash
npm install -g github:nico-buddy/buddy-kit
buddy-kit catalog add gh https://github.com/nico-buddy --scan
buddy-kit install ${p.name}@gh
buddy-kit scenario path ${p.name}   # locate the writable scenarios directory
\`\`\`

The skill's \`scenarios/\` directory belongs to you: add \`xxx.md\` files and register trigger conditions in \`INDEX.md\`. No need to edit \`SKILL.md\`, and installs/updates never overwrite it. Release packages only carry empty templates, so your local scenarios are never published.
`;
}

for (const { dir, lang } of RESTORE) {
  const root = path.join(TOOLS, dir);
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "buddy-kit.config.json"), "utf8"));
  const original = execFileSync("git", ["-C", root, "show", "HEAD~1:README.md"], { encoding: "utf8" });
  const section = lang === "en" ? enSection(cfg) : zhSection(cfg);
  const restored = (original.trimEnd() + section + "\n");
  fs.writeFileSync(path.join(root, "README.md"), restored, "utf8");
  console.log(`${dir}: restored ${lang} README.md + appended plugin section (${restored.split("\n").length} lines)`);
}
