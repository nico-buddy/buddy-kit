import { parseDocument } from "./anchors";
import type { LeakRule, ValidationIssue } from "./types";

/** 默认泄露规则：通用模式，命中即拒绝发布 */
export const DEFAULT_LEAK_RULES: LeakRule[] = [
  {
    name: "aliyun-project-id",
    pattern: "k8s-log-[0-9a-f]{16,}",
    level: "error",
    description: "阿里云 SLS project ID",
  },
  {
    name: "project-id-hex",
    pattern: "\\b[a-f0-9]{28,38}\\b",
    level: "warning",
    description: "疑似内部 project ID（长 hex 串）",
  },
  {
    name: "internal-project-prefix",
    pattern: "\\b(?:pro|sit2?|dev|uat|adv)-[a-z]+-[a-z]+(?:-[a-z]+)*\\b",
    level: "error",
    description: "内部项目命名（pro-crm-xxx 等）",
  },
  {
    name: "ticket-number",
    pattern: "\\b[A-Z]?\\d{2,4}[A-Z]\\d{2,5}\\b",
    level: "error",
    description: "内部单号（如 54K292）",
  },
  {
    name: "large-count",
    pattern: "\\b\\d{1,3}(?:,\\d{3})+\\b",
    level: "error",
    description: "实测计数（如 1,031,067）",
  },
  {
    name: "internal-date",
    pattern: "\\b20\\d{2}-\\d{2}-\\d{2}\\b",
    level: "warning",
    description: "具体日期（可能是实测复核日期）",
  },
  {
    name: "internal-domain",
    pattern: "\\b[a-z0-9-]+\\.(?:eainc\\.com|example\\.com|internal)\\b",
    level: "error",
    description: "内部域名",
  },
  {
    name: "absolute-home-path",
    pattern: "[A-Za-z]:\\\\Users\\\\|/home/[a-z]+/",
    level: "warning",
    description: "绝对路径",
  },
];

/** 泄露扫描 */
export function scanLeaks(
  text: string,
  rules: LeakRule[] = DEFAULT_LEAK_RULES,
  file = "<text>"
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const lines = text.split("\n");

  for (const rule of rules) {
    let re: RegExp;
    try {
      re = new RegExp(rule.pattern, "g");
    } catch {
      issues.push({
        level: "warning",
        code: "BAD_RULE",
        message: `泄露规则 ${rule.name} 的正则无效，已跳过`,
        file,
      });
      continue;
    }
    lines.forEach((line, i) => {
      re.lastIndex = 0;
      const m = re.exec(line);
      if (m) {
        issues.push({
          level: rule.level,
          code: "LEAK",
          message: `${rule.description}（规则 ${rule.name}）：${m[0]}`,
          file: `${file}:${i + 1}`,
        });
      }
    });
  }
  return issues;
}

/** 校验 base 与 overlay 的锚点一致性 */
export function validateAnchors(
  baseText: string,
  overlays: Array<{ name: string; text: string }>
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  let baseDoc;
  try {
    baseDoc = parseDocument(baseText, "base", "base/SKILL.md");
  } catch (err) {
    issues.push({
      level: "error",
      code: "ANCHOR",
      message: err instanceof Error ? err.message : String(err),
      file: "base/SKILL.md",
    });
    return issues;
  }

  if (baseDoc.blocks.length === 0) {
    issues.push({
      level: "warning",
      code: "NO_ANCHOR",
      message: "base 中没有定义任何 <!-- @overlay:id --> 锚点，overlay 无法生效",
      file: "base/SKILL.md",
    });
  }

  const baseIds = new Set(baseDoc.blocks.map((b) => b.id));
  const used = new Set<string>();

  for (const ov of overlays) {
    let ovDoc;
    try {
      ovDoc = parseDocument(ov.text, "overlay", ov.name);
    } catch (err) {
      issues.push({
        level: "error",
        code: "ANCHOR",
        message: err instanceof Error ? err.message : String(err),
        file: ov.name,
      });
      continue;
    }
    for (const b of ovDoc.blocks) {
      used.add(b.id);
      if (!baseIds.has(b.id)) {
        issues.push({
          level: "error",
          code: "ANCHOR_MISSING",
          message: `锚点 ${b.id} 在 base 中不存在（overlay: ${ov.name}）`,
          file: ov.name,
        });
      }
      if (!b.content.trim()) {
        issues.push({
          level: "warning",
          code: "EMPTY_OVERLAY",
          message: `锚点 ${b.id} 的 overlay 内容为空`,
          file: ov.name,
        });
      }
    }
  }

  for (const id of baseIds) {
    if (!used.has(id)) {
      issues.push({
        level: "warning",
        code: "UNUSED_ANCHOR",
        message: `锚点 ${id} 未被任何 overlay 使用，将保留 base 内容`,
        file: "base/SKILL.md",
      });
    }
  }

  return issues;
}

/** 综合校验 */
export function validateAll(
  baseText: string,
  overlays: Array<{ name: string; text: string }>,
  rules?: LeakRule[]
): ValidationIssue[] {
  return [
    ...validateAnchors(baseText, overlays),
    ...scanLeaks(baseText, rules, "base/SKILL.md"),
  ];
}

export function hasErrors(issues: ValidationIssue[]): boolean {
  return issues.some((i) => i.level === "error");
}
