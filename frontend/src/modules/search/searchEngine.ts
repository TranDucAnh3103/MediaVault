import { api } from '../../api/client';
import type { UnifiedSearchResponse } from '../../api/types';

export type SearchScope = 'all' | 'video' | 'short' | 'comic' | 'image';

const RECENT_SEARCHES_KEY = 'mediavault.recent_omni_searches';
const MAX_RECENT = 6;

export interface SearchQueryOptions {
  type?: SearchScope;
  page?: number;
  limit?: number;
  signal?: AbortSignal;
}

export async function runUnifiedSearch(
  query: string,
  opts: SearchQueryOptions = {},
): Promise<UnifiedSearchResponse> {
  const clean = query.trim();
  if (!clean) {
    return {
      query: '',
      type: opts.type || 'all',
      total: 0,
      videos: { items: [], total: 0 },
      shorts: { items: [], total: 0 },
      comics: { items: [], total: 0 },
      images: { items: [], total: 0 },
    };
  }
  return api.searchAll(
    clean,
    {
      type: opts.type || 'all',
      page: opts.page || 1,
      limit: opts.limit,
    },
    opts.signal,
  );
}

export function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function recordRecentSearch(query: string): string[] {
  const clean = query.trim();
  if (!clean) return loadRecentSearches();
  const next = [clean, ...loadRecentSearches().filter((q) => q.toLowerCase() !== clean.toLowerCase())].slice(
    0,
    MAX_RECENT,
  );
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}
