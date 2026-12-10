import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ChunkKind, RetrievedChunk } from '@/lib/ai/types';
import type { VectorStore } from './types';

interface HybridSearchRow {
  id: number;
  book_id: string;
  unit: string | null;
  lesson: string | null;
  heading_path: string | null;
  pdf_page_start: number | null;
  pdf_page_end: number | null;
  printed_page: string | null;
  kind: ChunkKind;
  content: string;
  similarity: number;
  score: number;
  keyword_coverage?: number | null;
}

interface BookRow {
  id: string;
  title: string;
  drive_id: string | null;
}

export class SupabaseVectorStore implements VectorStore {
  private readonly client: SupabaseClient;

  constructor(opts: { url: string; serviceRoleKey: string }) {
    if (!opts.url) {
      throw new Error('SupabaseVectorStore requires a non-empty url');
    }
    if (!opts.serviceRoleKey) {
      throw new Error('SupabaseVectorStore requires a non-empty serviceRoleKey');
    }
    this.client = createClient(opts.url, opts.serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }

  async hybridSearch(args: {
    subjectId: string;
    queryTextNorm: string;
    queryEmbedding: number[];
    candidates: number;
    limit: number;
  }): Promise<RetrievedChunk[]> {
    const { data, error } = await this.client.rpc('hybrid_search', {
      p_subject_id: args.subjectId,
      p_query_text: args.queryTextNorm,
      p_query_embedding: args.queryEmbedding,
      p_candidates: args.candidates,
      p_limit: args.limit,
    });

    if (error) {
      throw new Error(`Supabase hybrid_search failed: ${error.message}`);
    }

    const rows = (data ?? []) as HybridSearchRow[];
    return rows.map((row) => ({
      id: Number(row.id),
      bookId: row.book_id,
      unit: row.unit ?? undefined,
      lesson: row.lesson ?? undefined,
      headingPath: row.heading_path ?? undefined,
      pdfPageStart: row.pdf_page_start ?? undefined,
      pdfPageEnd: row.pdf_page_end ?? undefined,
      printedPage: row.printed_page ?? undefined,
      kind: row.kind,
      content: row.content,
      similarity: Number(row.similarity),
      score: Number(row.score),
      keywordCoverage:
        row.keyword_coverage === undefined || row.keyword_coverage === null
          ? undefined
          : Number(row.keyword_coverage),
    }));
  }

  async getBooks(
    bookIds: string[]
  ): Promise<Record<string, { title: string; driveId?: string }>> {
    const uniqueIds = Array.from(new Set(bookIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
      return {};
    }

    const { data, error } = await this.client
      .from('books')
      .select('id, title, drive_id')
      .in('id', uniqueIds);

    if (error) {
      throw new Error(`Supabase getBooks failed: ${error.message}`);
    }

    const rows = (data ?? []) as BookRow[];
    const result: Record<string, { title: string; driveId?: string }> = {};
    for (const row of rows) {
      result[row.id] = {
        title: row.title,
        driveId: row.drive_id ?? undefined,
      };
    }
    return result;
  }
}
