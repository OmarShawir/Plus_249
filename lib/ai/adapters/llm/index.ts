import { getMurshidConfig, type MurshidConfig } from '@/lib/ai/config';
import { GeminiLlmAdapter } from './gemini';
import type { LlmAdapter } from './types';

export type { LlmAdapter, LlmEvent } from './types';

export function createLlmAdapter(
  config: MurshidConfig = getMurshidConfig()
): LlmAdapter {
  switch (config.llm.provider) {
    case 'gemini':
      return new GeminiLlmAdapter({
        apiKey: config.llm.apiKey,
        model: config.llm.model,
      });
    default:
      throw new Error(`Unsupported LLM provider: ${String(config.llm.provider)}`);
  }
}
