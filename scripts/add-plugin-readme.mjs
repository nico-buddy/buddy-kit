#!/usr/bin/env node
// 给 9 个 Buddy 的 README 补一段 plugin 安装/场景说明，并同步 README.md。
// 幂等：已含「## 作为 Plugin 安装」的跳过。
import fs from "node:fs";
import path from "node:path";

const TOOLS = "D:/workspace/tools";
const PROJECTS = ["confluenceBuddy","dbBuddy","emailBuddy","kafkaBuddy","qiyuBuddy","slsBuddy","flowBuddy","pdsBuddy","testerQaBuddy"];

function section(p) {
  return `## 作为 Plugin 安装（AI agent 推荐）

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

for (const dir of PROJECTS) {
  const root = path.join(TOOLS, dir);
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "buddy-kit.config.json"), "utf8"));
  const zh = path.join(root, "README.zh-CN.md");
  if (!fs.existsSync(zh)) { console.log(`${dir}: no README.zh-CN, skip`); continue; }
  let text = fs.readFileSync(zh, "utf8");
  if (text.includes("## 作为 Plugin 安装")) { console.log(`${dir}: already has plugin section`); continue; }
  const marker = "## 安装";
  const idx = text.indexOf(marker);
  if (idx < 0) { console.log(`${dir}: no 安装 heading, skip`); continue; }
  text = text.slice(0, idx) + section(cfg) + text.slice(idx);
  fs.writeFileSync(zh, text, "utf8");
  // 同步 README.md（若存在，且此前与 zh 一致）
  const en = path.join(root, "README.md");
  if (fs.existsSync(en)) fs.writeFileSync(en, text, "utf8");
  console.log(`${dir}: added plugin section`);
}
