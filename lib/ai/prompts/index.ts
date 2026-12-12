import type { RetrievedChunk } from '@/lib/ai/types';
import * as v1 from '@/lib/ai/prompts/v1';
import * as v2 from '@/lib/ai/prompts/v2';

export interface PromptSet {
  system: string;
  buildUserMessage(question: string, chunks: readonly RetrievedChunk[]): string;
}

/** Prompt versions selectable with PROMPT_VERSION. Never edit a published version in place. */
export const PROMPTS: Readonly<Record<string, PromptSet>> = {
  v1: { system: v1.SYSTEM_PROMPT_V1, buildUserMessage: (q, c) => v1.buildUserMessage(q, c) },
  v2: { system: v2.SYSTEM_PROMPT_V2, buildUserMessage: v2.buildUserMessage },
};

export const PROMPT_VERSIONS = Object.keys(PROMPTS);
export const DEFAULT_PROMPT_VERSION = 'v2';

export function getPrompt(version: string): PromptSet {
  const prompt = PROMPTS[version];
  if (!prompt) throw new Error(`Unknown PROMPT_VERSION "${version}" (expected ${PROMPT_VERSIONS.join(', ')})`);
  return prompt;
}
