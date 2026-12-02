export type LlmEvent =
  | { type: 'text'; delta: string }
  | { type: 'usage'; tokensIn?: number; tokensOut?: number }
  | { type: 'done' };

export interface LlmAdapter {
  readonly model: string;
  generate(input: {
    system: string;
    user: string;
    maxOutputTokens: number;
    temperature: number;
    signal?: AbortSignal;
  }): AsyncIterable<LlmEvent>;
}
