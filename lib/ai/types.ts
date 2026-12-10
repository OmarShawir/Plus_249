export type ChunkKind = 'text' | 'definition' | 'worked_example' | 'exercise';

export interface RetrievedChunk {
  id: number;
  bookId: string;
  unit?: string;
  lesson?: string;
  headingPath?: string;
  pdfPageStart?: number;
  pdfPageEnd?: number;
  printedPage?: string;
  kind: ChunkKind;
  content: string;
  similarity: number; // semantic leg cosine similarity (0 if keyword-only)
  score: number; // fused RRF score
  keywordCoverage?: number; // share of the question's lexemes found in the chunk (0..1)
}

export interface Citation {
  marker: number; // the [n] shown in the answer
  chunkId: number;
  bookTitle: string;
  unit?: string;
  lesson?: string;
  page?: string; // printedPage if known, else pdf page
  driveId?: string; // to open the book via the existing preview
}
