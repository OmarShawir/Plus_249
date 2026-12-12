import { z } from 'zod';
import { DEFAULT_PROMPT_VERSION, PROMPT_VERSIONS } from '@/lib/ai/prompts';

export type EnvSource = Record<string, string | undefined>;

const optionalTrimmed = z
  .string()
  .optional()
  .transform((val) => {
    const trimmed = val?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  });

function positiveIntFromEnv(name: string, defaultValue: number) {
  return z
    .string()
    .optional()
    .transform((val, ctx) => {
      const trimmed = val?.trim();
      if (!trimmed) return defaultValue;
      const parsed = Number(trimmed);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${name} must be a positive integer`,
        });
        return z.NEVER;
      }
      return parsed;
    });
}

function numberInRangeFromEnv(
  name: string,
  defaultValue: number,
  min: number,
  max: number
) {
  return z
    .string()
    .optional()
    .transform((val, ctx) => {
      const trimmed = val?.trim();
      if (!trimmed) return defaultValue;
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${name} must be a number between ${min} and ${max}`,
        });
        return z.NEVER;
      }
      return parsed;
    });
}

function booleanFromEnv(name: string, defaultValue: boolean) {
  return z
    .string()
    .optional()
    .transform((val, ctx) => {
      const trimmed = val?.trim().toLowerCase();
      if (!trimmed) return defaultValue;
      if (trimmed === 'true') return true;
      if (trimmed === 'false') return false;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${name} must be "true" or "false"`,
      });
      return z.NEVER;
    });
}

const rawEnvSchema = z.object({
  NEXT_PUBLIC_MURSHID_ENABLED: booleanFromEnv(
    'NEXT_PUBLIC_MURSHID_ENABLED',
    false
  ),

  LLM_PROVIDER: optionalTrimmed.transform((v) => v ?? 'gemini'),
  LLM_MODEL: optionalTrimmed,
  LLM_MAX_OUTPUT_TOKENS: positiveIntFromEnv('LLM_MAX_OUTPUT_TOKENS', 700),
  LLM_TEMPERATURE: numberInRangeFromEnv('LLM_TEMPERATURE', 0.2, 0, 2),
  LLM_TIMEOUT_MS: positiveIntFromEnv('LLM_TIMEOUT_MS', 30000),
  GEMINI_API_KEY: optionalTrimmed,

  EMBED_PROVIDER: optionalTrimmed.transform((v) => v ?? 'gemini'),
  EMBED_MODEL: optionalTrimmed,
  EMBED_DIM: positiveIntFromEnv('EMBED_DIM', 768),

  SUPABASE_URL: optionalTrimmed,
  SUPABASE_SERVICE_ROLE_KEY: optionalTrimmed,

  RETRIEVAL_TOP_N: positiveIntFromEnv('RETRIEVAL_TOP_N', 6),
  RETRIEVAL_CANDIDATES: positiveIntFromEnv('RETRIEVAL_CANDIDATES', 20),
  SIMILARITY_THRESHOLD: numberInRangeFromEnv('SIMILARITY_THRESHOLD', 0.55, 0, 1),
  KEYWORD_COVERAGE_THRESHOLD: numberInRangeFromEnv('KEYWORD_COVERAGE_THRESHOLD', 0.7, 0, 1),

  RL_PER_MINUTE: positiveIntFromEnv('RL_PER_MINUTE', 5),
  RL_PER_DAY: positiveIntFromEnv('RL_PER_DAY', 30),
  RL_IP_SALT: optionalTrimmed,
  MAX_QUESTION_CHARS: positiveIntFromEnv('MAX_QUESTION_CHARS', 600),

  PROMPT_VERSION: optionalTrimmed
    .transform((v) => v ?? DEFAULT_PROMPT_VERSION)
    .refine((v) => PROMPT_VERSIONS.includes(v), {
      message: `PROMPT_VERSION must be one of: ${PROMPT_VERSIONS.join(', ')}`,
    }),
  CACHE_ENABLED: booleanFromEnv('CACHE_ENABLED', true),
});

export interface MurshidConfig {
  enabled: boolean;
  llm: {
    provider: 'gemini';
    model: string;
    maxOutputTokens: number;
    temperature: number;
    timeoutMs: number;
    apiKey: string;
  };
  embeddings: {
    provider: 'gemini';
    model: string;
    dimensions: number;
    apiKey: string;
  };
  supabase: {
    url: string;
    serviceRoleKey: string;
  };
  retrieval: {
    topN: number;
    candidates: number;
    similarityThreshold: number;
    keywordCoverageThreshold: number;
  };
  rateLimit: {
    perMinute: number;
    perDay: number;
    ipSalt: string;
    maxQuestionChars: number;
  };
  promptVersion: string;
  cacheEnabled: boolean;
}

export function isMurshidEnabled(env: EnvSource = process.env): boolean {
  return env.NEXT_PUBLIC_MURSHID_ENABLED?.trim().toLowerCase() === 'true';
}

/**
 * Parse and validate Murshid configuration from environment variables.
 * Never includes secret values in thrown error messages.
 * Fails fast when `NEXT_PUBLIC_MURSHID_ENABLED=true` and required vars are missing.
 */
export function parseMurshidConfig(
  env: EnvSource = process.env
): MurshidConfig {
  const parsed = rawEnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid Murshid configuration: ${details}`);
  }

  const data = parsed.data;
  const errors: string[] = [];

  if (data.LLM_PROVIDER !== 'gemini') {
    errors.push(`Unsupported LLM_PROVIDER "${data.LLM_PROVIDER}" (expected "gemini")`);
  }
  if (data.EMBED_PROVIDER !== 'gemini') {
    errors.push(`Unsupported EMBED_PROVIDER "${data.EMBED_PROVIDER}" (expected "gemini")`);
  }

  if (data.SUPABASE_URL) {
    try {
      const url = new URL(data.SUPABASE_URL);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        errors.push('SUPABASE_URL must use http or https');
      }
    } catch {
      errors.push('SUPABASE_URL must be a valid URL');
    }
  }

  if (data.NEXT_PUBLIC_MURSHID_ENABLED) {
    const requiredWhenEnabled: Array<[keyof typeof data, string]> = [
      ['LLM_MODEL', 'LLM_MODEL is required when Murshid is enabled'],
      ['GEMINI_API_KEY', 'GEMINI_API_KEY is required when Murshid is enabled'],
      ['EMBED_MODEL', 'EMBED_MODEL is required when Murshid is enabled'],
      ['SUPABASE_URL', 'SUPABASE_URL is required when Murshid is enabled'],
      [
        'SUPABASE_SERVICE_ROLE_KEY',
        'SUPABASE_SERVICE_ROLE_KEY is required when Murshid is enabled',
      ],
      ['RL_IP_SALT', 'RL_IP_SALT is required when Murshid is enabled'],
    ];

    for (const [key, msg] of requiredWhenEnabled) {
      if (!data[key]) {
        errors.push(msg);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid Murshid configuration: ${errors.join('; ')}`);
  }

  return {
    enabled: data.NEXT_PUBLIC_MURSHID_ENABLED,
    llm: {
      provider: 'gemini',
      model: data.LLM_MODEL ?? '',
      maxOutputTokens: data.LLM_MAX_OUTPUT_TOKENS,
      temperature: data.LLM_TEMPERATURE,
      timeoutMs: data.LLM_TIMEOUT_MS,
      apiKey: data.GEMINI_API_KEY ?? '',
    },
    embeddings: {
      provider: 'gemini',
      model: data.EMBED_MODEL ?? '',
      dimensions: data.EMBED_DIM,
      apiKey: data.GEMINI_API_KEY ?? '',
    },
    supabase: {
      url: data.SUPABASE_URL ?? '',
      serviceRoleKey: data.SUPABASE_SERVICE_ROLE_KEY ?? '',
    },
    retrieval: {
      topN: data.RETRIEVAL_TOP_N,
      candidates: data.RETRIEVAL_CANDIDATES,
      similarityThreshold: data.SIMILARITY_THRESHOLD,
      keywordCoverageThreshold: data.KEYWORD_COVERAGE_THRESHOLD,
    },
    rateLimit: {
      perMinute: data.RL_PER_MINUTE,
      perDay: data.RL_PER_DAY,
      ipSalt: data.RL_IP_SALT ?? '',
      maxQuestionChars: data.MAX_QUESTION_CHARS,
    },
    promptVersion: data.PROMPT_VERSION,
    cacheEnabled: data.CACHE_ENABLED,
  };
}

export function getMurshidConfig(): MurshidConfig {
  return parseMurshidConfig(process.env);
}
