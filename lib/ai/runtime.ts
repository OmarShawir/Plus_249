import { createDbStores } from '@/lib/ai/adapters/db';
import { createEmbeddingsAdapter } from '@/lib/ai/adapters/embeddings';
import { createLlmAdapter } from '@/lib/ai/adapters/llm';
import { createVectorStore } from '@/lib/ai/adapters/vectorstore';
import type { AskDeps } from '@/lib/ai/ask.service';
import { getMurshidConfig, type MurshidConfig } from '@/lib/ai/config';
import type { FeedbackStore } from '@/lib/ai/feedback';
import { CircuitBreaker, resilientEmbeddings, resilientLlm, type RetryOptions } from '@/lib/ai/resilience';

/** Open after 3 consecutive provider failures; stay open at least 30 s (longer if the provider asks). */
const BREAKER = { failureThreshold: 3, cooldownMs: 30_000 } as const;
/** One quick retry for transient provider errors, before any output is streamed. */
const RETRY: RetryOptions = { retries: 1, delayMs: 700 };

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
      llm: resilientLlm(createLlmAdapter(config), new CircuitBreaker('llm', BREAKER), RETRY),
      embeddings: resilientEmbeddings(
        createEmbeddingsAdapter(config),
        new CircuitBreaker('embeddings', BREAKER),
        RETRY
      ),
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
