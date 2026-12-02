import type { RetrievedChunk } from '@/lib/ai/types';

export interface VectorStore {
  hybridSearch(args: {
    subjectId: string;
    queryTextNorm: string;
    queryEmbedding: number[];
    candidates: number;
    limit: number;
  }): Promise<RetrievedChunk[]>;
  getBooks(
    bookIds: string[]
  ): Promise<Record<string, { title: string; driveId?: string }>>;
}
