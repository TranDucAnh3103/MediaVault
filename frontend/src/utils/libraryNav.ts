import { api } from '../api/client';
import type { MediaItem } from '../api/types';
import { readBrowsingPosition, saveBrowsingPosition } from './browsingPosition';

export interface WatchNavState {
  fromLibrary?: boolean | string;
  fromRollback?: string;
  librarySearch?: string;
  focusMediaId?: string;
  focusId?: string;
  pageItems?: MediaItem[];
}

export interface BackToLibraryTarget {
  to: string;
  state?: WatchNavState;
}

const LAST_LIBRARY_SEARCH_KEY = 'mediavault.library.lastSearch';
const LIBRARY_VIEW_MODE_KEY = 'mediavault.library.viewMode';
const PAGE_RELATED_VIDEOS_KEY = 'mediavault.watch.pageRelated.v1';

export function savePageRelatedVideos(items: MediaItem[]): void {
  try {
    if (!items || items.length === 0) {
      sessionStorage.removeItem(PAGE_RELATED_VIDEOS_KEY);
      return;
    }
    // Keep at most 48 items to stay compact in sessionStorage.
    sessionStorage.setItem(PAGE_RELATED_VIDEOS_KEY, JSON.stringify(items.slice(0, 48)));
  } catch {
    // Ignore storage quota or restricted context
  }
}

export function loadPageRelatedVideos(): MediaItem[] {
  try {
    const raw = sessionStorage.getItem(PAGE_RELATED_VIDEOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MediaItem[]) : [];
  } catch {
    return [];
  }
}

export function saveLastLibrarySearch(search: string): void {
  const cleaned = new URLSearchParams(search);
  cleaned.delete('focus_id');
  cleaned.delete('focus');
  const qs = cleaned.toString();
  try {
    sessionStorage.setItem(LAST_LIBRARY_SEARCH_KEY, qs);
  } catch {
    // Ignore storage quota or private mode restrictions
  }
  saveBrowsingPosition('library', qs);
}

export function loadLastLibrarySearch(): string | null {
  try {
    const sessionVal = sessionStorage.getItem(LAST_LIBRARY_SEARCH_KEY);
    if (sessionVal !== null) return sessionVal;
  } catch {
    // Ignore storage quota or private mode restrictions
  }
  return readBrowsingPosition('library') || null;
}

export function saveLibraryViewMode(mode: 'grid' | 'list'): void {
  try {
    sessionStorage.setItem(LIBRARY_VIEW_MODE_KEY, mode);
  } catch {
    // Ignore storage restrictions
  }
}

export function loadLibraryViewMode(): 'grid' | 'list' {
  try {
    return sessionStorage.getItem(LIBRARY_VIEW_MODE_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

export async function resolveBackToLibraryTarget(
  mediaId: string | undefined,
  navState: WatchNavState | null,
): Promise<BackToLibraryTarget> {
  if (!mediaId) {
    return { to: '/library' };
  }

  const savedSearch = navState?.librarySearch ?? loadLastLibrarySearch();
  if (navState?.fromLibrary && navState.focusMediaId === mediaId && savedSearch !== null) {
    return {
      to: savedSearch ? `/library?${savedSearch}` : '/library',
      state: { focusMediaId: mediaId },
    };
  }

  try {
    const sp = new URLSearchParams(savedSearch || '');
    const limitNum = Number(sp.get('limit'));
    const validLimit = Number.isInteger(limitNum) && limitNum >= 1 ? limitNum : 12;

    const pos = await api.getMediaPosition(mediaId, {
      limit: validLimit,
      sort: sp.get('sort') || undefined,
      orientation: (sp.get('orientation') as 'landscape' | 'portrait' | null) || undefined,
      collectionId: sp.get('collection_id') || undefined,
      tagId: sp.get('tag_id') || undefined,
      status: sp.get('status') || undefined,
      thumbnailStatus: sp.get('poster') || undefined,
      favorite: sp.get('favorite') === 'true' ? true : undefined,
      q: sp.get('q') || undefined,
    });

    const next = new URLSearchParams();
    if (pos.found) {
      for (const key of ['q', 'sort', 'orientation', 'status', 'poster', 'collection_id', 'tag_id', 'favorite', 'manage']) {
        const val = sp.get(key);
        if (val) next.set(key, val);
      }
      if (pos.page > 1) next.set('page', String(pos.page));
    } else {
      if (pos.default_page > 1) next.set('page', String(pos.default_page));
    }
    if (validLimit !== 12) next.set('limit', String(validLimit));

    const qs = next.toString();
    return {
      to: qs ? `/library?${qs}` : '/library',
      state: { focusMediaId: mediaId },
    };
  } catch {
    return {
      to: savedSearch ? `/library?${savedSearch}` : '/library',
      state: { focusMediaId: mediaId },
    };
  }
}
