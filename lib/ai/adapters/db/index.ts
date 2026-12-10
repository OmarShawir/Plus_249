import { getMurshidConfig, type MurshidConfig } from '@/lib/ai/config';
import type { QaCacheStore } from '@/lib/ai/cache';
import type { RateLimitStore } from '@/lib/ai/rate-limit';
import type { UsageLogStore } from '@/lib/ai/usage-log';
import {
  SupabaseQaCacheStore,
  SupabaseRateLimitStore,
  SupabaseUsageLogStore,
  createServiceClient,
} from './supabase';

export interface DbStores {
  rateLimit: RateLimitStore;
  cache: QaCacheStore;
  usageLog: UsageLogStore;
}

export function createDbStores(config: MurshidConfig = getMurshidConfig()): DbStores {
  const client = createServiceClient(config.supabase);
  return {
    rateLimit: new SupabaseRateLimitStore(client),
    cache: new SupabaseQaCacheStore(client),
    usageLog: new SupabaseUsageLogStore(client),
  };
}
