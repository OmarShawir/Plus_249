import { GoogleGenAI } from '@google/genai';
import { toUpstreamError } from '../gemini-errors';
import type { EmbeddingsAdapter } from './types';

export class GeminiEmbeddingsAdapter implements EmbeddingsAdapter {
  readonly model: string;
  readonly dimensions: number;
  private readonly client: GoogleGenAI;

  constructor(opts: { apiKey: string; model: string; dimensions: number }) {
    if (!opts.apiKey) {
      throw new Error('GeminiEmbeddingsAdapter requires a non-empty apiKey');
    }
    if (!opts.model) {
      throw new Error('GeminiEmbeddingsAdapter requires a non-empty model');
    }
    if (!Number.isInteger(opts.dimensions) || opts.dimensions <= 0) {
      throw new Error(
        'GeminiEmbeddingsAdapter requires a positive integer dimensions value'
      );
    }
    this.model = opts.model;
    this.dimensions = opts.dimensions;
    this.client = new GoogleGenAI({ apiKey: opts.apiKey });
  }

  async embedQuery(text: string): Promise<number[]> {
    let response;
    try {
      response = await this.client.models.embedContent({
        model: this.model,
        contents: text,
        config: {
          taskType: 'RETRIEVAL_QUERY',
          outputDimensionality: this.dimensions,
        },
      });
    } catch (err) {
      throw toUpstreamError(err);
    }

    const values = response.embeddings?.[0]?.values;
    if (!values || values.length === 0) {
      throw new Error(
        `Gemini embeddings returned no vector values for model "${this.model}"`
      );
    }

    if (values.length !== this.dimensions) {
      throw new Error(
        `Embedding dimension mismatch for model "${this.model}": expected ${this.dimensions}, got ${values.length}`
      );
    }

    return values;
  }
}
