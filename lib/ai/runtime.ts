import { createDbStores } from '@/lib/ai/adapters/db';
import { createEmbeddingsAdapter } from '@/lib/ai/adapters/embeddings';
import { createLlmAdapter } from '@/lib/ai/adapters/llm';
import { createVectorStore } from '@/lib/ai/adapters/vectorstore';
import type { AskDeps } from '@/lib/ai/ask.service';
import type { MurshidConfig } from '@/lib/ai/config';

/** Wire the production adapters from validated config (server-only). */
export function createAskDeps(config: MurshidConfig): AskDeps {
  const db = createDbStores(config);
  return {
    llm: createLlmAdapter(config),
    embeddings: createEmbeddingsAdapter(config),
    store: createVectorStore(config),
    rateLimit: db.rateLimit,
    cache: db.cache,
    usageLog: db.usageLog,
    config: {
      topN: config.retrieval.topN,
      candidates: config.retrieval.candidates,
      similarityThreshold: config.retrieval.similarityThreshold,
      keywordCoverageThreshold: config.retrieval.keywordCoverageThreshold,
      perMinute: config.rateLimit.perMinute,
      perDay: config.rateLimit.perDay,
      ipSalt: config.rateLimit.ipSalt,
      promptVersion: config.promptVersion,
      cacheEnabled: config.cacheEnabled,
      maxOutputTokens: config.llm.maxOutputTokens,
      temperature: config.llm.temperature,
      llmTimeoutMs: config.llm.timeoutMs,
    },
  };
}
