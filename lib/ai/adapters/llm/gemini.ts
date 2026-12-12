import { GoogleGenAI, type GenerateContentResponseUsageMetadata } from '@google/genai';
import { toUpstreamError } from '../gemini-errors';
import type { LlmAdapter, LlmEvent } from './types';

export class GeminiLlmAdapter implements LlmAdapter {
  readonly model: string;
  private readonly client: GoogleGenAI;

  constructor(opts: { apiKey: string; model: string }) {
    if (!opts.apiKey) {
      throw new Error('GeminiLlmAdapter requires a non-empty apiKey');
    }
    if (!opts.model) {
      throw new Error('GeminiLlmAdapter requires a non-empty model');
    }
    this.model = opts.model;
    this.client = new GoogleGenAI({ apiKey: opts.apiKey });
  }

  async *generate(input: {
    system: string;
    user: string;
    maxOutputTokens: number;
    temperature: number;
    signal?: AbortSignal;
  }): AsyncIterable<LlmEvent> {
    try {
      yield* this.stream(input);
    } catch (err) {
      throw toUpstreamError(err);
    }
  }

  private async *stream(input: {
    system: string;
    user: string;
    maxOutputTokens: number;
    temperature: number;
    signal?: AbortSignal;
  }): AsyncGenerator<LlmEvent> {
    const stream = await this.client.models.generateContentStream({
      model: this.model,
      contents: input.user,
      config: {
        systemInstruction: input.system,
        maxOutputTokens: input.maxOutputTokens,
        temperature: input.temperature,
        abortSignal: input.signal,
      },
    });

    let lastUsage: GenerateContentResponseUsageMetadata | undefined;

    for await (const chunk of stream) {
      if (input.signal?.aborted) {
        break;
      }
      const delta = chunk.text;
      if (delta) {
        yield { type: 'text', delta };
      }
      if (chunk.usageMetadata) {
        lastUsage = chunk.usageMetadata;
      }
    }

    if (lastUsage) {
      yield {
        type: 'usage',
        tokensIn: lastUsage.promptTokenCount,
        tokensOut: lastUsage.candidatesTokenCount,
      };
    }

    yield { type: 'done' };
  }
}
