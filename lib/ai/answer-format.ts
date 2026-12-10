/**
 * Pure helpers that turn a streamed answer into safe render blocks (no HTML).
 * Shared by ChatPanel; kept free of React so they can be unit tested.
 */

export type InlinePart = { type: 'text'; text: string } | { type: 'cite'; marker: number };

export type AnswerBlock =
  | { type: 'paragraph'; parts: InlinePart[] }
  | { type: 'list'; ordered: boolean; items: InlinePart[][] };

const MARKER_GROUP_RE = /\[\s*([0-9٠-٩]+(?:\s*[,،]\s*[0-9٠-٩]+)*)\s*\]/g;
const ORDERED_ITEM_RE = /^\s*(?:[0-9٠-٩]+|[أابجده])\s*[.)\-]\s+/;
const BULLET_ITEM_RE = /^\s*[-•*]\s+/;

function toAsciiInt(token: string): number {
  return Number.parseInt(
    token.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)),
    10
  );
}

/** Split text into text parts and citation markers, keeping only `allowed` markers. */
export function splitInline(text: string, allowed: ReadonlySet<number>): InlinePart[] {
  const parts: InlinePart[] = [];
  const re = new RegExp(MARKER_GROUP_RE.source, 'g');
  let last = 0;
  let match: RegExpExecArray | null;
  const pushText = (t: string) => {
    if (!t) return;
    const prev = parts[parts.length - 1];
    if (prev && prev.type === 'text') prev.text += t;
    else parts.push({ type: 'text', text: t });
  };
  while ((match = re.exec(text)) !== null) {
    pushText(text.slice(last, match.index));
    for (const token of match[1].split(/[,،]/)) {
      const n = toAsciiInt(token);
      if (allowed.has(n)) parts.push({ type: 'cite', marker: n });
    }
    last = match.index + match[0].length;
  }
  pushText(text.slice(last));
  // Tidy spaces left behind by removed markers ("نص  ." -> "نص .")
  return parts
    .map((p) => (p.type === 'text' ? { ...p, text: p.text.replace(/[ \t]{2,}/g, ' ') } : p))
    .filter((p) => p.type !== 'text' || p.text.length > 0);
}

/**
 * Group lines into paragraphs and lists. While streaming, `allowed` may be empty;
 * markers then disappear until the final `done` event supplies citations.
 */
export function toBlocks(text: string, allowed: ReadonlySet<number>): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];

  const flushParagraph = () => {
    const joined = paragraph.join(' ').trim();
    if (joined) blocks.push({ type: 'paragraph', parts: splitInline(joined, allowed) });
    paragraph = [];
  };

  for (const line of lines) {
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const ordered = ORDERED_ITEM_RE.test(line);
    const bullet = !ordered && BULLET_ITEM_RE.test(line);
    if (ordered || bullet) {
      flushParagraph();
      const content = line.replace(ordered ? ORDERED_ITEM_RE : BULLET_ITEM_RE, '').trim();
      const prev = blocks[blocks.length - 1];
      const item = splitInline(content, allowed);
      if (prev && prev.type === 'list' && prev.ordered === ordered) prev.items.push(item);
      else blocks.push({ type: 'list', ordered, items: [item] });
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  return blocks;
}
