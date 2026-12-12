import { describe, expect, it } from 'vitest';
import { isMurshidEnabled, parseMurshidConfig } from '@/lib/ai/config';

const validEnabledEnv = {
  NEXT_PUBLIC_MURSHID_ENABLED: 'true',
  LLM_PROVIDER: 'gemini',
  LLM_MODEL: 'gemini-3.5-flash-lite',
  LLM_MAX_OUTPUT_TOKENS: '700',
  LLM_TEMPERATURE: '0.2',
  GEMINI_API_KEY: 'test-gemini-secret-value',
  EMBED_PROVIDER: 'gemini',
  EMBED_MODEL: 'gemini-embedding-001',
  EMBED_DIM: '768',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-supabase-service-secret',
  RETRIEVAL_TOP_N: '6',
  RETRIEVAL_CANDIDATES: '20',
  SIMILARITY_THRESHOLD: '0.55',
  RL_PER_MINUTE: '5',
  RL_PER_DAY: '30',
  RL_IP_SALT: 'test-salt-secret',
  MAX_QUESTION_CHARS: '600',
  PROMPT_VERSION: 'v1',
  CACHE_ENABLED: 'true',
};

describe('parseMurshidConfig', () => {
  it('allows missing Murshid secrets when feature flag is false', () => {
    const cfg = parseMurshidConfig({ NEXT_PUBLIC_MURSHID_ENABLED: 'false' });
    expect(cfg.enabled).toBe(false);
    expect(cfg.embeddings.dimensions).toBe(768);
    expect(cfg.retrieval.topN).toBe(6);
    expect(cfg.cacheEnabled).toBe(true);
  });

  it('parses a complete enabled configuration', () => {
    const cfg = parseMurshidConfig(validEnabledEnv);
    expect(cfg.enabled).toBe(true);
    expect(cfg.llm.model).toBe('gemini-3.5-flash-lite');
    expect(cfg.llm.temperature).toBe(0.2);
    expect(cfg.embeddings.model).toBe('gemini-embedding-001');
    expect(cfg.embeddings.dimensions).toBe(768);
    expect(cfg.supabase.url).toBe('https://example.supabase.co');
    expect(cfg.promptVersion).toBe('v1');
  });

  it('fails fast when enabled and required variables are missing', () => {
    expect(() =>
      parseMurshidConfig({
        NEXT_PUBLIC_MURSHID_ENABLED: 'true',
        LLM_MODEL: 'gemini-3.5-flash-lite',
      })
    ).toThrow(/GEMINI_API_KEY.*EMBED_MODEL.*SUPABASE_URL/);
  });

  it('defaults to prompt v2 and rejects unknown prompt versions', () => {
    const { PROMPT_VERSION: _omit, ...withoutVersion } = validEnabledEnv;
    expect(parseMurshidConfig(withoutVersion).promptVersion).toBe('v2');
    expect(() => parseMurshidConfig({ ...validEnabledEnv, PROMPT_VERSION: 'v9' })).toThrow(
      /PROMPT_VERSION must be one of: v1, v2/
    );
  });

  it('rejects invalid numeric values', () => {
    expect(() =>
      parseMurshidConfig({
        ...validEnabledEnv,
        EMBED_DIM: 'not-a-number',
      })
    ).toThrow(/EMBED_DIM must be a positive integer/);

    expect(() =>
      parseMurshidConfig({
        ...validEnabledEnv,
        SIMILARITY_THRESHOLD: '1.5',
      })
    ).toThrow(/SIMILARITY_THRESHOLD must be a number between 0 and 1/);

    expect(() =>
      parseMurshidConfig({
        ...validEnabledEnv,
        LLM_MAX_OUTPUT_TOKENS: '-10',
      })
    ).toThrow(/LLM_MAX_OUTPUT_TOKENS must be a positive integer/);
  });

  it('rejects invalid SUPABASE_URL and never leaks secret values in errors', () => {
    expect(() =>
      parseMurshidConfig({
        ...validEnabledEnv,
        SUPABASE_URL: 'not-a-url',
      })
    ).toThrow(/SUPABASE_URL must be a valid URL/);

    let thrownMessage = '';
    try {
      parseMurshidConfig({
        ...validEnabledEnv,
        EMBED_MODEL: '',
      });
    } catch (err) {
      thrownMessage = (err as Error).message;
    }
    expect(thrownMessage).toContain('EMBED_MODEL');
    expect(thrownMessage).not.toContain('test-gemini-secret-value');
    expect(thrownMessage).not.toContain('test-supabase-service-secret');
    expect(thrownMessage).not.toContain('test-salt-secret');
  });

  it('reports feature flag status accurately', () => {
    expect(isMurshidEnabled({ NEXT_PUBLIC_MURSHID_ENABLED: 'true' })).toBe(true);
    expect(isMurshidEnabled({ NEXT_PUBLIC_MURSHID_ENABLED: 'false' })).toBe(
      false
    );
    expect(isMurshidEnabled({})).toBe(false);
  });
});
