import { AnchorError } from "./errors";
import { normalizeBlockContent, parseDocument } from "./anchors";
import type { Block } from "./types";

export interface MergeOptions {
  /** 是否保留 base 中的锚点标记（默认 true，产物可继续作为 base） */
  keepAnchors?: boolean;
}

export interface MergeResult {
  text: string;
  applied: Array<{ id: string; action: string; source: string }>;
  warnings: string[];
}

interface BlockEdits {
  /** 最后一个 replace 生效（高优先级覆盖低优先级） */
  replace?: { content: string; source: string };
  /** 最后一个 prepend 生效 */
  prepend?: { content: string; source: string };
  /** append 按顺序全部保留 */
  appends: Array<{ content: string; source: string }>;
}

/**
 * 合成：base + 多个 overlay（按优先级从低到高）
 *
 * - replace: 用 overlay 内容替换 base 块的内容
 * - append:  在 base 块闭合标签后追加 overlay 内容（全部累积）
 * - prepend: 在 base 块开标签前插入 overlay 内容（高优先级生效）
 *
 * 按块位置重建输出，多个 overlay 对同一块的操作互不破坏位置。
 */
export function merge(
  baseText: string,
  overlays: Array<{ name: string; text: string }>,
  options: MergeOptions = {}
): MergeResult {
  const keepAnchors = options.keepAnchors ?? true;
  const baseDoc = parseDocument(baseText, "base", "base/SKILL.md");
  const byId = new Map<string, Block>();
  for (const b of baseDoc.blocks) byId.set(b.id, b);

  const edits = new Map<string, BlockEdits>();
  const editFor = (id: string): BlockEdits => {
    let e = edits.get(id);
    if (!e) {
      e = { appends: [] };
      edits.set(id, e);
    }
    return e;
  };

  const applied: MergeResult["applied"] = [];

  for (const overlay of overlays) {
    const ovDoc = parseDocument(overlay.text, "overlay", overlay.name);
    for (const block of ovDoc.blocks) {
      const target = byId.get(block.id);
      if (!target) {
        throw new AnchorError(
          `overlay "${overlay.name}" 引用了 base 中不存在的锚点：${block.id}`,
          { source: overlay.name, id: block.id }
        );
      }
      const content = normalizeBlockContent(block.content);
      const e = editFor(block.id);

      switch (block.action) {
        case "replace":
          e.replace = { content, source: overlay.name };
          break;
        case "prepend":
          e.prepend = { content, source: overlay.name };
          break;
        case "append":
          e.appends.push({ content, source: overlay.name });
          break;
      }
      applied.push({ id: block.id, action: block.action ?? "replace", source: overlay.name });
    }
  }

  // 按块位置重建
  const pieces: Array<{ start: number; end: number; text: string; order: number }> = [];
  let order = 0;

  for (const block of baseDoc.blocks) {
    const e = edits.get(block.id);
    const finalContent = e?.replace ? e.replace.content : normalizeBlockContent(block.content);

    if (e?.prepend) {
      pieces.push({
        start: block.lineStart,
        end: block.lineStart,
        text: `${e.prepend.content}\n\n`,
        order: order++,
      });
    }

    const blockText = keepAnchors
      ? `<!-- @overlay:${block.id} -->\n${finalContent}\n<!-- /overlay -->`
      : finalContent;
    pieces.push({ start: block.lineStart, end: block.lineEnd, text: blockText, order: order++ });

    if (e && e.appends.length > 0) {
      const appendText = e.appends.map((a) => a.content).join("\n\n");
      pieces.push({
        start: block.lineEnd,
        end: block.lineEnd,
        text: `\n\n${appendText}`,
        order: order++,
      });
    }
  }

  pieces.sort((a, b) => a.start - b.start || a.order - b.order);

  let result = "";
  let cursor = 0;
  for (const p of pieces) {
    if (p.start < cursor) continue;
    result += baseText.slice(cursor, p.start);
    result += p.text;
    cursor = p.end;
  }
  result += baseText.slice(cursor);

  const used = new Set(applied.map((a) => a.id));
  const warnings: string[] = [];
  for (const id of byId.keys()) {
    if (!used.has(id)) {
      warnings.push(`锚点 ${id} 未被任何 overlay 覆盖，使用 base 通用内容`);
    }
  }

  return { text: result, applied, warnings };
}
