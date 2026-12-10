import { createDbStores } from '@/lib/ai/adapters/db';
import { createEmbeddingsAdapter } from '@/lib/ai/adapters/embeddings';
import { createLlmAdapter } from '@/lib/ai/adapters/llm';
import { createVectorStore } from '@/lib/ai/adapters/vectorstore';
import type { AskDeps } from '@/lib/ai/ask.service';
import { getMurshidConfig, type MurshidConfig } from '@/lib/ai/config';
import type { FeedbackStore } from '@/lib/ai/feedback';

export interface MurshidRuntime {
  config: MurshidConfig;
  deps: AskDeps;
  feedback: FeedbackStore;
}

/** Wire the production adapters from validated config (server-only). */
export function createRuntime(config: MurshidConfig): MurshidRuntime {
  const db = createDbStores(config);
  return {
    config,
    feedback: db.feedback,
    deps: {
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
    },
  };
}

let cachedRuntime: MurshidRuntime | null = null;

/** One runtime per server instance. Throws on invalid config (messages carry no secrets). */
export function getRuntime(): MurshidRuntime {
  if (!cachedRuntime) cachedRuntime = createRuntime(getMurshidConfig());
  return cachedRuntime;
}
