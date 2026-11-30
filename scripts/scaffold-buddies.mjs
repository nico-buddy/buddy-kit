#!/usr/bin/env node
// 批量为 Buddy 项目生成 buddy-kit/plugin 通用件。
// 只生成机械文件：buddy-kit.config.json、scripts/{bundle,release}.mjs、
// .github/workflows/ci.yml、skills/base/scenarios/{INDEX,README}.md，
// 并给 package.json 注入 esbuild devDependency 与 bundle script。
// 定制文档（SKILL.md / references/*）由人工/Agent 另行编写，本脚本不覆盖。

import fs from "node:fs";
import path from "node:path";

const TOOLS = "D:/workspace/tools";
const TEMPLATE = path.join(TOOLS, "jiraBuddy");

// 每个项目的专属参数。bundle=false 表示非标准入口，不生成 bundle/CI bundle 步骤。
const PROJECTS = [
  { dir: "confluenceBuddy", name: "confluence-query", bin: "cfb", skill: "confluence-query-playbook", version: "0.1.0", desc: "只读 Confluence Data Center / Server 查询 CLI（cfb）与路由 playbook" },
  { dir: "dbBuddy", name: "db-query", bin: "dbb", skill: "db-query-playbook", version: "0.1.0", desc: "只读多数据库（MySQL）查询 CLI（dbb）与路由 playbook" },
  { dir: "emailBuddy", name: "email", bin: "emailb", skill: "email-playbook", version: "0.1.0", desc: "邮件读写 CLI（emailb，IMAP 读 / SMTP 发）与路由 playbook" },
  { dir: "kafkaBuddy", name: "kafka-query", bin: "kafkab", skill: "kafka-query-playbook", version: "0.1.0", desc: "Kafka 检视 CLI（kafkab）与路由 playbook" },
  { dir: "qiyuBuddy", name: "qiyu", bin: "qiyub", skill: "qiyu-playbook", version: "0.1.0", desc: "七鱼工单模板查询 CLI（qiyub）与路由 playbook" },
  { dir: "slsBuddy", name: "sls-query", bin: "slsb", skill: "sls-query-playbook", version: "0.1.0", desc: "阿里云 SLS 日志查询 CLI（slsb）与路由 playbook", base: "skills/base" },
  { dir: "flowBuddy", name: "flow", bin: "flowb", skill: "flow-playbook", version: "0.1.0", desc: "CRM 需求流转 CLI（flowb）与路由 playbook" },
  { dir: "pdsBuddy", name: "pds", bin: "pdsb", skill: "pds-playbook", version: "0.1.0", desc: "PDS 隐私数据系统查询 CLI（pdsb）与路由 playbook" },
  { dir: "testerQaBuddy", name: "qa", bin: "qab", skill: "qa-playbook", version: "0.2.0", desc: "ACTP Wiki 知识库助手 CLI（qab）与路由 playbook", bundle: false },
];

const TARGETS = ["workbuddy", "claude-code", "cursor", "agent-plugin"];

function readTemplate(rel) {
  return fs.readFileSync(path.join(TEMPLATE, rel), "utf8");
}

function writeIfAbsent(file, content) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
  return true;
}

function makeConfig(p) {
  const cli = {
    bin: p.bin,
    path: ".",
    ...(p.bundle === false ? {} : { bundle: `dist/${p.bin}` }),
  };
  const cfg = {
    version: 1,
    name: p.name,
    version_string: p.version,
    description: p.desc,
    cli,
    playbook: { skill: p.skill, base: p.base ?? "skills/base" },
    targets: TARGETS,
  };
  return JSON.stringify(cfg, null, 2) + "\n";
}

function makeBundle(p) {
  // jiraBuddy 模板只把 outfile 从 dist/jirab 改成 dist/<bin>
  return readTemplate("scripts/bundle.mjs").replace("dist/jirab", `dist/${p.bin}`);
}

function makeRelease() {
  // release.mjs 完全通用（从 config 读 bin/bundle），原样复制
  return readTemplate("scripts/release.mjs");
}

function makeCi(p) {
  let ci = readTemplate(".github/workflows/ci.yml");
  ci = ci.replaceAll("dist/jirab", `dist/${p.bin}`);
  ci = ci.replaceAll("dist/plugin/workbuddy/bin/jirab", `dist/plugin/workbuddy/bin/${p.bin}`);
  if (p.bundle === false) {
    // 非标准入口：去掉 bundle 与其验证步骤，release 里跳过 bin（config 无 bundle 字段）
    ci = ci.replace(/      - name: Build CLI bundle\n        run: npm run bundle\n/, "");
    ci = ci.replace(/      - name: Verify bundle runs standalone\n        run: \|\n          test -x dist\/\S+\n          \.\/dist\/\S+ --version\n/, "");
    ci = ci.replace(/      - name: Verify plugin bin works\n        run: \|\n          test -x dist\/plugin\/workbuddy\/bin\/\S+\n          \.\/dist\/plugin\/workbuddy\/bin\/\S+ --version\n/, "");
  }
  return ci;
}

function makeScenarioIndex(p) {
  const tpl = readTemplate("skills/base/scenarios/INDEX.md");
  return tpl.replace("（示例：用户提供内网 Jira key）", `（示例：使用 ${p.bin} 的某个具体场景）`);
}

function makeScenarioReadme() {
  return readTemplate("skills/base/scenarios/README.md");
}

function injectPackageJson(p) {
  const file = path.join(TOOLS, p.dir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  let changed = false;
  if (!pkg.scripts) { pkg.scripts = {}; changed = true; }
  if (p.bundle !== false && !pkg.scripts.bundle) {
    pkg.scripts.bundle = "node scripts/bundle.mjs";
    changed = true;
  }
  if (!pkg.devDependencies) { pkg.devDependencies = {}; changed = true; }
  if (!pkg.devDependencies.esbuild) {
    pkg.devDependencies.esbuild = "^0.25.0";
    changed = true;
  }
  if (changed) fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n", "utf8");
  return changed;
}

const report = [];
for (const p of PROJECTS) {
  const root = path.join(TOOLS, p.dir);
  if (!fs.existsSync(root)) { report.push(`${p.dir}: MISSING, skip`); continue; }
  const made = [];
  if (writeIfAbsent(path.join(root, "buddy-kit.config.json"), makeConfig(p))) made.push("config");
  if (writeIfAbsent(path.join(root, "scripts/bundle.mjs"), makeBundle(p))) made.push("bundle.mjs");
  if (writeIfAbsent(path.join(root, "scripts/release.mjs"), makeRelease())) made.push("release.mjs");
  if (writeIfAbsent(path.join(root, ".github/workflows/ci.yml"), makeCi(p))) made.push("ci.yml");
  if (writeIfAbsent(path.join(root, "skills/base/scenarios/INDEX.md"), makeScenarioIndex(p))) made.push("scenarios/INDEX.md");
  if (writeIfAbsent(path.join(root, "skills/base/scenarios/README.md"), makeScenarioReadme())) made.push("scenarios/README.md");
  if (injectPackageJson(p)) made.push("package.json");
  report.push(`${p.dir}: ${made.length ? made.join(", ") : "no changes (all exist)"}`);
}
console.log(report.join("\n"));
