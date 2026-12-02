import { getMurshidConfig, type MurshidConfig } from '@/lib/ai/config';
import { SupabaseVectorStore } from './supabase';
import type { VectorStore } from './types';

export type { VectorStore } from './types';

export function createVectorStore(
  config: MurshidConfig = getMurshidConfig()
): VectorStore {
  return new SupabaseVectorStore({
    url: config.supabase.url,
    serviceRoleKey: config.supabase.serviceRoleKey,
  });
}
