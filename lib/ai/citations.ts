import { REFUSAL_SENTENCE } from '@/lib/ai/prompts/v1';
import type { Citation, RetrievedChunk } from '@/lib/ai/types';

/** Matches `[1]`, `[12]`, `[1، 2]`, `[1,2]` and Arabic-Indic digits like `[٢]`. */
const MARKER_GROUP_RE = /\[\s*([0-9٠-٩]+(?:\s*[,،]\s*[0-9٠-٩]+)*)\s*\]/g;

function toAsciiInt(token: string): number {
  const ascii = token.replace(/[٠-٩]/g, (d) =>
    String(d.charCodeAt(0) - 0x0660)
  );
  return Number.parseInt(ascii, 10);
}

/** All markers in order of first appearance (duplicates removed, invalid kept). */
export function parseMarkers(text: string): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  const re = new RegExp(MARKER_GROUP_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    for (const token of match[1].split(/[,،]/)) {
      const n = toAsciiInt(token.trim());
      if (Number.isFinite(n) && !seen.has(n)) {
        seen.add(n);
        result.push(n);
      }
    }
  }
  return result;
}

/** Markers that point at a chunk actually sent to the model (1..chunkCount). */
export function validMarkers(text: string, chunkCount: number): number[] {
  return parseMarkers(text).filter((n) => n >= 1 && n <= chunkCount);
}

/**
 * Remove markers outside 1..chunkCount from `text`, keeping valid ones.
 * A group like `[1، 9]` with k=3 becomes `[1]`; a group with no valid marker disappears.
 */
export function stripInvalidMarkers(text: string, chunkCount: number): string {
  return text.replace(MARKER_GROUP_RE, (_whole, group: string) => {
    const kept = group
      .split(/[,،]/)
      .map((t) => toAsciiInt(t.trim()))
      .filter((n) => n >= 1 && n <= chunkCount);
    return kept.map((n) => `[${n}]`).join('');
  });
}

function normalizeForRefusal(text: string): string {
  return text
    .replace(/[«»"'“”]/g, '')
    .replace(/[.。\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when the whole answer is the refusal sentence (section 9.3). */
export function isRefusalAnswer(text: string): boolean {
  return normalizeForRefusal(text) === normalizeForRefusal(REFUSAL_SENTENCE);
}

export interface BookInfo {
  title: string;
  driveId?: string;
}

/**
 * Build citations from valid markers. Metadata comes only from the retrieved
 * chunks and the books table, never from model output.
 */
export function buildCitations(
  text: string,
  chunks: readonly RetrievedChunk[],
  books: Readonly<Record<string, BookInfo>>
): Citation[] {
  return validMarkers(text, chunks.length).map((marker) => {
    const chunk = chunks[marker - 1];
    const book = books[chunk.bookId];
    const page =
      chunk.printedPage ??
      (chunk.pdfPageStart !== undefined ? String(chunk.pdfPageStart) : undefined);
    return {
      marker,
      chunkId: chunk.id,
      bookTitle: book?.title ?? '',
      unit: chunk.unit,
      lesson: chunk.lesson,
      page,
      driveId: book?.driveId,
    };
  });
}
