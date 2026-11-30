import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSkill } from "../src/builder";
import { buildPublishPackage } from "../src/formats";
import { initScenarioDir, listScenarios } from "../src/scenarios";
import type { ProjectConfig } from "../src/types";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bk-sc-test-"));
}

const SKILL = `---
name: demo-playbook
description: demo
---

# Demo

## 通用说明

这部分是产品内容，更新时会被替换。
`;

test("build 时产品文件被替换，用户 scenarios/ 原样保留", () => {
  const root = tmp();
  const base = path.join(root, "base");
  const out = path.join(root, "out");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "SKILL.md"), SKILL, "utf8");
  fs.mkdirSync(path.join(out, "scenarios"), { recursive: true });
  fs.writeFileSync(path.join(out, "scenarios", "my-case.md"), "# 我的场景\n\n私有内容：A-12345\n", "utf8");
  fs.writeFileSync(path.join(out, "scenarios", "INDEX.md"), "| 触发 | 文件 |\n|---|---|\n| x | my-case.md |\n", "utf8");

  // 模拟上游更新：base 内容变了
  const updated = SKILL.replace("这部分是产品内容，更新时会被替换。", "新版产品内容。");
  fs.writeFileSync(path.join(base, "SKILL.md"), updated, "utf8");

  const result = buildSkill(base, "demo-playbook", { outDir: out });

  expect(result.mode).toBe("scenarios");
  expect(result.scenariosPreserved).toBe(true);
  expect(fs.readFileSync(path.join(out, "SKILL.md"), "utf8")).toContain("新版产品内容。");
  expect(fs.readFileSync(path.join(out, "SKILL.md"), "utf8")).not.toContain("更新时会被替换");
  expect(fs.readFileSync(path.join(out, "scenarios", "my-case.md"), "utf8")).toBe(
    "# 我的场景\n\n私有内容：A-12345\n"
  );
  expect(fs.readFileSync(path.join(out, "scenarios", "INDEX.md"), "utf8")).toContain("my-case.md");
});

test("首次安装时 base 里的 scenarios 模板会被带过去", () => {
  const root = tmp();
  const base = path.join(root, "base");
  const out = path.join(root, "out");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "SKILL.md"), SKILL, "utf8");
  initScenarioDir(base, "demo");
  fs.writeFileSync(path.join(base, "references.md"), "reference content\n", "utf8");

  buildSkill(base, "demo-playbook", { outDir: out });

  expect(fs.existsSync(path.join(out, "scenarios", "INDEX.md"))).toBe(true);
  expect(fs.existsSync(path.join(out, "references.md"))).toBe(true);
  expect(listScenarios(out).files).toContain("INDEX.md");
});

test("checkOnly 不落盘", () => {
  const root = tmp();
  const base = path.join(root, "base");
  const out = path.join(root, "out");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "SKILL.md"), SKILL, "utf8");

  const result = buildSkill(base, "demo-playbook", { outDir: out, checkOnly: true });

  expect(result.mode).toBe("scenarios");
  expect(fs.existsSync(out)).toBe(false);
});

test("publish 只带场景模板，不打包私有场景文件", () => {
  const root = tmp();
  const proj = path.join(root, "proj");
  const base = path.join(proj, "skills", "base");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "SKILL.md"), SKILL, "utf8");
  initScenarioDir(base, "demo");
  fs.writeFileSync(path.join(base, "scenarios", "secret-case.md"), "私有场景\n", "utf8");

  const cfg: ProjectConfig = {
    version: 1,
    name: "demo",
    playbook: { skill: "demo-playbook", base: "skills/base" },
    targets: ["workbuddy"],
  };
  const out = path.join(root, "pub");
  const result = buildPublishPackage(proj, cfg, "workbuddy", out);

  const skillDir = path.join(out, "workbuddy", "skills", "demo-playbook");
  const published = result.files.filter((f) => f.includes("scenarios"));
  expect(published.some((f) => f.endsWith("scenarios/INDEX.md"))).toBe(true);
  expect(published.some((f) => f.endsWith("scenarios/README.md"))).toBe(true);
  expect(published.some((f) => f.includes("secret-case"))).toBe(false);
  expect(fs.existsSync(path.join(skillDir, "scenarios", "secret-case.md"))).toBe(false);
  expect(fs.readFileSync(path.join(skillDir, "scenarios", "INDEX.md"), "utf8")).toContain("本地场景索引");
});

test("publish 在 base 无场景目录时仍生成模板", () => {
  const root = tmp();
  const proj = path.join(root, "proj");
  const base = path.join(proj, "skills", "base");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "SKILL.md"), SKILL, "utf8");

  const cfg: ProjectConfig = {
    version: 1,
    name: "demo",
    playbook: { skill: "demo-playbook", base: "skills/base" },
    targets: ["workbuddy"],
  };
  const out = path.join(root, "pub");
  buildPublishPackage(proj, cfg, "workbuddy", out);

  const skillDir = path.join(out, "workbuddy", "skills", "demo-playbook");
  expect(fs.existsSync(path.join(skillDir, "scenarios", "INDEX.md"))).toBe(true);
  expect(fs.existsSync(path.join(skillDir, "scenarios", "README.md"))).toBe(true);
});

test("publish 泄露扫描覆盖场景模板", () => {
  const root = tmp();
  const proj = path.join(root, "proj");
  const base = path.join(proj, "skills", "base");
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(path.join(base, "SKILL.md"), SKILL, "utf8");
  initScenarioDir(base, "demo");
  fs.writeFileSync(
    path.join(base, "scenarios", "INDEX.md"),
    "| project k8s-log-c0bddb0c645bf4acca328ccce01cd6aa1 | 单号 54K292 | 1,031,067 行 |\n",
    "utf8"
  );

  const cfg: ProjectConfig = {
    version: 1,
    name: "demo",
    playbook: { skill: "demo-playbook", base: "skills/base" },
    targets: ["workbuddy"],
  };
  expect(() =>
    buildPublishPackage(proj, cfg, "workbuddy", path.join(root, "pub"))
  ).toThrow();
});

test("旧 overlay 模式仍可用，且同样保留 scenarios/", () => {
  const root = tmp();
  const base = path.join(root, "base");
  const out = path.join(root, "out");
  const ov = path.join(root, "ov");
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(ov, { recursive: true });
  fs.mkdirSync(path.join(out, "scenarios"), { recursive: true });
  fs.writeFileSync(path.join(out, "scenarios", "keep.md"), "keep me\n", "utf8");
  fs.writeFileSync(
    path.join(base, "SKILL.md"),
    `# Demo\n\n<!-- @overlay:intro -->\n## 简介\n通用\n<!-- /overlay -->\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(ov, "SKILL.overlay.md"),
    `<!-- @replace:intro -->\n## 简介\n本地版\n<!-- /overlay -->\n`,
    "utf8"
  );

  const result = buildSkill(base, "demo-playbook", { outDir: out, overlayDir: ov });

  expect(result.mode).toBe("overlay");
  expect(result.applied).toHaveLength(1);
  expect(fs.readFileSync(path.join(out, "SKILL.md"), "utf8")).toContain("本地版");
  expect(fs.readFileSync(path.join(out, "scenarios", "keep.md"), "utf8")).toBe("keep me\n");
});
