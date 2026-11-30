import { parseDocument } from "../src/anchors";
import { merge } from "../src/merger";
import { scanLeaks, validateAnchors, hasErrors, DEFAULT_LEAK_RULES } from "../src/validator";

const BASE = `# Test Playbook

Intro text.

<!-- @overlay:decision-tree -->
## 决策树
通用骨架
<!-- /overlay -->

Middle text.

<!-- @overlay:pitfalls -->
## 语法坑
通用坑
<!-- /overlay -->

Tail.
`;

describe("anchors", () => {
  test("解析 base 块", () => {
    const doc = parseDocument(BASE, "base");
    expect(doc.blocks.map((b) => b.id)).toEqual(["decision-tree", "pitfalls"]);
    expect(doc.blocks[0].content).toContain("通用骨架");
  });

  test("base 中混入 overlay 操作应报错", () => {
    const bad = `<!-- @replace:x -->\nfoo\n<!-- /overlay -->`;
    expect(() => parseDocument(bad, "base")).toThrow();
  });

  test("缺少闭标签应报错", () => {
    expect(() => parseDocument(`<!-- @overlay:x -->\nfoo`, "base")).toThrow();
  });

  test("嵌套锚点应报错", () => {
    const nested = `<!-- @overlay:a -->\n<!-- @overlay:b -->\nx\n<!-- /overlay -->\n<!-- /overlay -->`;
    expect(() => parseDocument(nested, "base")).toThrow(/嵌套/);
  });

  test("重复 id 应报错", () => {
    const dup = `<!-- @overlay:a -->\n1\n<!-- /overlay -->\n<!-- @overlay:a -->\n2\n<!-- /overlay -->`;
    expect(() => parseDocument(dup, "base")).toThrow(/重复/);
  });
});

describe("merge", () => {
  test("replace 替换内容", () => {
    const ov = `<!-- @replace:decision-tree -->\n## 决策树\n我的特殊场景\n<!-- /overlay -->`;
    const r = merge(BASE, [{ name: "local", text: ov }]);
    expect(r.text).toContain("我的特殊场景");
    expect(r.text).not.toContain("通用骨架");
    expect(r.text).toContain("<!-- @overlay:decision-tree -->");
    expect(r.applied).toHaveLength(1);
  });

  test("append 在块后追加，保留 base", () => {
    const ov = `<!-- @append:pitfalls -->\n## 补充坑\n新坑\n<!-- /overlay -->`;
    const r = merge(BASE, [{ name: "local", text: ov }]);
    expect(r.text).toContain("通用坑");
    expect(r.text).toContain("新坑");
  });

  test("多 overlay 按优先级叠加", () => {
    const team = `<!-- @replace:decision-tree -->\n团队版\n<!-- /overlay -->`;
    const local = `<!-- @replace:decision-tree -->\n个人版\n<!-- /overlay -->`;
    const r = merge(BASE, [
      { name: "team", text: team },
      { name: "local", text: local },
    ]);
    expect(r.text).toContain("个人版");
    expect(r.text).not.toContain("团队版");
  });

  test("引用不存在的锚点应报错", () => {
    const ov = `<!-- @replace:do-not-exist -->\nx\n<!-- /overlay -->`;
    expect(() => merge(BASE, [{ name: "local", text: ov }])).toThrow(/不存在/);
  });

  test("keepAnchors=false 输出纯净文档", () => {
    const ov = `<!-- @replace:decision-tree -->\n我的版\n<!-- /overlay -->`;
    const r = merge(BASE, [{ name: "local", text: ov }], { keepAnchors: false });
    expect(r.text).not.toContain("@overlay");
    expect(r.text).toContain("我的版");
  });
});

describe("validator", () => {
  test("锚点校验检出缺失", () => {
    const ov = `<!-- @replace:ghost -->\nx\n<!-- /overlay -->`;
    const issues = validateAnchors(BASE, [{ name: "local", text: ov }]);
    expect(hasErrors(issues)).toBe(true);
    expect(issues.some((i) => i.code === "ANCHOR_MISSING")).toBe(true);
  });

  test("泄露扫描检出 project ID 和单号", () => {
    const text = "project k8s-log-c0bddb0c645bf4acca328ccce01cd6aa1 and 54K292 plus 1,031,067 rows";
    const issues = scanLeaks(text, DEFAULT_LEAK_RULES);
    expect(hasErrors(issues)).toBe(true);
    expect(issues.some((i) => i.message.includes("k8s-log"))).toBe(true);
    expect(issues.some((i) => i.message.includes("单号"))).toBe(true);
    expect(issues.some((i) => i.message.includes("实测计数"))).toBe(true);
  });

  test("干净文本通过泄露扫描", () => {
    const text = "# Clean Playbook\n\nUse slsb query with --profile <name>.";
    const issues = scanLeaks(text, DEFAULT_LEAK_RULES);
    expect(hasErrors(issues)).toBe(false);
  });
});
