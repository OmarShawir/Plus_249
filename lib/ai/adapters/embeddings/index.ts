import { getMurshidConfig, type MurshidConfig } from '@/lib/ai/config';
import { GeminiEmbeddingsAdapter } from './gemini';
import type { EmbeddingsAdapter } from './types';

export type { EmbeddingsAdapter } from './types';

export function createEmbeddingsAdapter(
  config: MurshidConfig = getMurshidConfig()
): EmbeddingsAdapter {
  switch (config.embeddings.provider) {
    case 'gemini':
      return new GeminiEmbeddingsAdapter({
        apiKey: config.embeddings.apiKey,
        model: config.embeddings.model,
        dimensions: config.embeddings.dimensions,
      });
    default:
      throw new Error(
        `Unsupported embeddings provider: ${String(config.embeddings.provider)}`
      );
  }
}
