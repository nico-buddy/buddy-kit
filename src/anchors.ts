import { AnchorError } from "./errors";
import type { Block, OverlayAction, ParsedDoc } from "./types";

/**
 * 锚点语法（与标题文本解耦，改标题不断链）：
 *
 *   base 可扩展区：
 *     <!-- @overlay:decision-tree -->
 *     ... 通用内容 ...
 *     <!-- /overlay -->
 *
 *   overlay 差异区：
 *     <!-- @replace:decision-tree -->
 *     ... 你的内容 ...
 *     <!-- /overlay -->
 *
 *   操作：replace / append / prepend
 */

interface OpenMatch {
  action: "overlay" | OverlayAction;
  id: string;
  start: number;
  end: number;
}

const OPEN_RE = /<!--\s*@(overlay|replace|append|prepend):([A-Za-z0-9_.-]+)\s*-->/g;
const CLOSE_RE = /<!--\s*\/overlay\s*-->/g;

export type DocKind = "base" | "overlay";

/** 收集所有开标签（matchAll 每次返回新迭代器，无共享状态） */
function collectOpens(text: string): OpenMatch[] {
  const out: OpenMatch[] = [];
  for (const m of text.matchAll(OPEN_RE)) {
    out.push({
      action: m[1] as OpenMatch["action"],
      id: m[2],
      start: m.index!,
      end: m.index! + m[0].length,
    });
  }
  return out;
}

/** 收集所有闭标签位置 */
function collectCloses(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(CLOSE_RE)) {
    out.push({ start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** 解析文档中的锚点块 */
export function parseDocument(text: string, kind: DocKind, file = "<text>"): ParsedDoc {
  const opens = collectOpens(text);
  const closes = collectCloses(text);
  const blocks: Block[] = [];
  const seen = new Set<string>();

  // 行首/行尾偏移表，用于整块替换
  const lineStarts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") lineStarts.push(i + 1);
  }
  const lineStartOf = (pos: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lineStarts[lo];
  };
  const lineEndOf = (pos: number): number => {
    for (const s of lineStarts) if (s > pos) return s;
    return text.length;
  };

  for (let i = 0; i < opens.length; i++) {
    const open = opens[i];

    const kindOk = kind === "base" ? open.action === "overlay" : open.action !== "overlay";
    if (!kindOk) {
      throw new AnchorError(
        `锚点 @${open.action}:${open.id} 出现在 ${kind} 文档中，类型不匹配`,
        { file, id: open.id }
      );
    }
    if (seen.has(open.id)) {
      throw new AnchorError(`锚点 id 重复：${open.id}`, { file, id: open.id });
    }
    seen.add(open.id);

    // 第一个在开标签之后的闭标签
    const close = closes.find((c) => c.start > open.end);
    if (!close) {
      throw new AnchorError(`锚点 @${open.action}:${open.id} 缺少闭合标签 <!-- /overlay -->`, {
        file,
        id: open.id,
      });
    }

    // 嵌套检查：下一个开标签若落在本块内部，即嵌套
    const nextOpen = opens[i + 1];
    if (nextOpen && nextOpen.start < close.start) {
      throw new AnchorError(
        `锚点 ${open.id} 内部嵌套了 @${nextOpen.action}:${nextOpen.id}；不支持嵌套`,
        { file, id: open.id }
      );
    }

    // 孤儿闭标签检查：闭标签数量必须与开标签一一对应，且按顺序配对
    blocks.push({
      id: open.id,
      action: kind === "overlay" ? (open.action as OverlayAction) : undefined,
      content: text.slice(open.end, close.start),
      openStart: open.start,
      openEnd: open.end,
      closeStart: close.start,
      closeEnd: close.end,
      lineStart: lineStartOf(open.start),
      lineEnd: lineEndOf(close.end - 1),
    });
  }

  if (blocks.length > 0) {
    const pairedCloses = new Set(blocks.map((b) => b.closeStart));
    for (const c of closes) {
      if (!pairedCloses.has(c.start)) {
        throw new AnchorError("发现孤立的 <!-- /overlay --> 闭合标签，没有对应的开标签", {
          file,
        });
      }
    }
  } else if (closes.length > 0) {
    throw new AnchorError("发现孤立的 <!-- /overlay --> 闭合标签，没有对应的开标签", {
      file,
    });
  }

  return { text, blocks };
}

/** 把内容规整为块内容：去掉首尾空行，保留内部格式 */
export function normalizeBlockContent(content: string): string {
  return content.replace(/^\n/, "").replace(/\n$/, "");
}

/** 列出文档中所有锚点 id */
export function listAnchorIds(doc: ParsedDoc): string[] {
  return doc.blocks.map((b) => b.id);
}
