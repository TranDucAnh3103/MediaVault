import { api } from '../api/client';
import type { WatchNavState } from './libraryNav';

export type RollbackContentKind = 'video' | 'short' | 'comic' | 'image';

export interface RollbackOrigin {
  kind: RollbackContentKind;
  route: string;
  search?: string;
  page?: number;
  limit?: number;
  sort?: string;
  favorite?: boolean;
  q?: string;
  focusId?: string;
}

export interface RollbackTarget {
  to: string;
  focusId: string;
  page: number;
  state: { focusMediaId: string; focusId: string };
}

interface RollbackAdapter {
  defaultRoute: string;
  defaultSearch?: string;
  buildSearchParams: (origin: RollbackOrigin, page: number, focusId: string) => URLSearchParams;
  resolvePage?: (
    itemId: string,
    origin: RollbackOrigin,
    defaultLimit: number,
  ) => Promise<number | null>;
}

const SESSION_ORIGIN_PREFIX = 'mediavault.rollback.origin.';

const REGISTRY: Record<RollbackContentKind, RollbackAdapter> = {
  video: {
    defaultRoute: '/library',
    buildSearchParams: (origin, page, focusId) => {
      const sp = new URLSearchParams(origin.search || '');
      sp.set('page', String(page));
      sp.set('focus_id', focusId);
      if (origin.sort && !sp.has('sort')) sp.set('sort', origin.sort);
      if (origin.favorite && !sp.has('favorite')) sp.set('favorite', 'true');
      if (origin.q && !sp.has('q')) sp.set('q', origin.q);
      return sp;
    },
    resolvePage: async (itemId, origin, defaultLimit) => {
      const sp = new URLSearchParams(origin.search || '');
      const limit = origin.limit || Number(sp.get('limit')) || defaultLimit;
      const orientation = (sp.get('orientation') || 'landscape') as 'landscape' | 'portrait' | '';
      const pos = await api.getMediaPosition(itemId, {
        limit,
        sort: origin.sort || sp.get('sort') || 'newest',
        orientation,
        collectionId: sp.get('collection_id') || '',
        tagId: sp.get('tag_id') || '',
        status: sp.get('status') || '',
        thumbnailStatus: sp.get('thumbnail_status') || '',
        favorite: origin.favorite ?? sp.get('favorite') === 'true',
        q: origin.q ?? sp.get('q') ?? '',
      });
      return pos.found && pos.page >= 1 ? pos.page : null;
    },
  },
  short: {
    // I.3 & I.6: Exiting Shorts ALWAYS targets portrait library (/library?orientation=portrait) at exact index
    defaultRoute: '/library',
    defaultSearch: '?orientation=portrait',
    buildSearchParams: (origin, page, focusId) => {
      const sp = new URLSearchParams(origin.search || '');
      sp.set('orientation', 'portrait');
      sp.set('page', String(page));
      sp.set('focus_id', focusId);
      if (origin.sort && !sp.has('sort')) sp.set('sort', origin.sort);
      if (origin.favorite && !sp.has('favorite')) sp.set('favorite', 'true');
      if (origin.q && !sp.has('q')) sp.set('q', origin.q);
      return sp;
    },
    resolvePage: async (itemId, origin, defaultLimit) => {
      const sp = new URLSearchParams(origin.search || '');
      const limit = origin.limit || Number(sp.get('limit')) || defaultLimit;
      const pos = await api.getMediaPosition(itemId, {
        limit,
        sort: origin.sort || sp.get('sort') || 'newest',
        orientation: 'portrait',
        collectionId: sp.get('collection_id') || '',
        tagId: sp.get('tag_id') || '',
        status: sp.get('status') || '',
        thumbnailStatus: sp.get('thumbnail_status') || '',
        favorite: origin.favorite ?? sp.get('favorite') === 'true',
        q: origin.q ?? sp.get('q') ?? '',
      });
      return pos.found && pos.page >= 1 ? pos.page : null;
    },
  },
  comic: {
    defaultRoute: '/comics',
    buildSearchParams: (origin, page, focusId) => {
      const sp = new URLSearchParams(origin.search || '');
      sp.set('page', String(page));
      sp.set('focus_id', focusId);
      if (origin.sort && !sp.has('sort')) sp.set('sort', origin.sort);
      if (origin.favorite && !sp.has('favorite')) sp.set('favorite', 'true');
      if (origin.q && !sp.has('q')) sp.set('q', origin.q);
      return sp;
    },
    resolvePage: async (itemId, origin, defaultLimit) => {
      const sp = new URLSearchParams(origin.search || '');
      const limit = origin.limit || Number(sp.get('limit')) || defaultLimit;
      const pos = await api.getComicPosition(itemId, {
        limit,
        sort: origin.sort || sp.get('sort') || 'newest',
        favorite: origin.favorite ?? sp.get('favorite') === 'true',
        q: origin.q ?? sp.get('q') ?? '',
      });
      return pos.found && pos.page >= 1 ? pos.page : null;
    },
  },
  image: {
    defaultRoute: '/images',
    buildSearchParams: (origin, page, focusId) => {
      const sp = new URLSearchParams(origin.search || '');
      sp.set('page', String(page));
      sp.set('focus_id', focusId);
      if (origin.sort && !sp.has('sort')) sp.set('sort', origin.sort);
      if (origin.favorite && !sp.has('favorite')) sp.set('favorite', 'true');
      if (origin.q && !sp.has('q')) sp.set('q', origin.q);
      return sp;
    },
    resolvePage: async (itemId, origin, defaultLimit) => {
      const sp = new URLSearchParams(origin.search || '');
      const limit = origin.limit || Number(sp.get('limit')) || defaultLimit;
      const pos = await api.getImagePosition(itemId, {
        limit,
        sort: origin.sort || sp.get('sort') || 'newest',
        favorite: origin.favorite ?? sp.get('favorite') === 'true',
        q: origin.q ?? sp.get('q') ?? '',
      });
      return pos.found && pos.page >= 1 ? pos.page : null;
    },
  },
};

export function saveRollbackOrigin(kind: RollbackContentKind, origin: RollbackOrigin): void {
  try {
    sessionStorage.setItem(`${SESSION_ORIGIN_PREFIX}${kind}`, JSON.stringify(origin));
  } catch {
    // Ignore storage errors
  }
}

export function loadRollbackOrigin(kind: RollbackContentKind): RollbackOrigin | null {
  try {
    const raw = sessionStorage.getItem(`${SESSION_ORIGIN_PREFIX}${kind}`);
    if (!raw) return null;
    return JSON.parse(raw) as RollbackOrigin;
  } catch {
    return null;
  }
}

export function buildViewerNavState(origin: RollbackOrigin): WatchNavState {
  const sp = origin.search || '';
  const searchParams = new URLSearchParams(sp);
  if (origin.page && origin.page >= 1) searchParams.set('page', String(origin.page));
  if (origin.sort) searchParams.set('sort', origin.sort);
  if (origin.favorite) searchParams.set('favorite', 'true');
  if (origin.q) searchParams.set('q', origin.q);
  if (origin.kind === 'short') {
    searchParams.set('orientation', 'portrait');
  }
  const qs = searchParams.toString();
  const fullPath = `${origin.route}${qs ? `?${qs}` : ''}`;
  saveRollbackOrigin(origin.kind, { ...origin, search: qs ? `?${qs}` : '' });
  return {
    fromLibrary: origin.kind === 'video' || origin.kind === 'short' ? fullPath : undefined,
    fromRollback: fullPath,
    librarySearch: qs ? `?${qs}` : '',
    focusId: origin.focusId,
    rollbackOrigin: origin,
  } as WatchNavState & { fromRollback?: string; rollbackOrigin?: RollbackOrigin };
}

export async function resolveBackToListTarget(
  kind: RollbackContentKind,
  itemId: string,
  navState?: (WatchNavState & { fromRollback?: string; rollbackOrigin?: RollbackOrigin }) | null,
  defaultLimit = 24,
): Promise<RollbackTarget> {
  const adapter = REGISTRY[kind];
  const savedOrigin = navState?.rollbackOrigin ?? loadRollbackOrigin(kind);

  let route = adapter.defaultRoute;
  let search = savedOrigin?.search ?? navState?.librarySearch ?? adapter.defaultSearch ?? '';

  if (savedOrigin?.route && savedOrigin.route.startsWith('/')) {
    // Enforce I.6: Shorts always exit back to portrait library (/library?orientation=portrait)
    route = kind === 'short' ? '/library' : savedOrigin.route;
  } else if (typeof navState?.fromLibrary === 'string' && navState.fromLibrary.startsWith('/') && kind !== 'short') {
    const [p, s] = navState.fromLibrary.split('?');
    route = p || adapter.defaultRoute;
    if (s) search = `?${s}`;
  } else if (typeof navState?.fromRollback === 'string' && navState.fromRollback.startsWith('/') && kind !== 'short') {
    const [p, s] = navState.fromRollback.split('?');
    route = p || adapter.defaultRoute;
    if (s) search = `?${s}`;
  }

  const origin: RollbackOrigin = {
    kind,
    route,
    search,
    page: savedOrigin?.page,
    limit: savedOrigin?.limit ?? defaultLimit,
    sort: savedOrigin?.sort,
    favorite: savedOrigin?.favorite,
    q: savedOrigin?.q,
    focusId: itemId,
  };

  let page = origin.page && origin.page >= 1 ? origin.page : 1;
  const sp = new URLSearchParams(search);
  const rawPage = Number(sp.get('page'));
  const hasOriginPage = Boolean(origin.page && origin.page >= 1) || (Number.isFinite(rawPage) && rawPage >= 1);
  if (!origin.page && Number.isFinite(rawPage) && rawPage >= 1) {
    page = rawPage;
  }

  const navFocus = navState?.focusMediaId || navState?.focusId;
  const cameFromSameItem = Boolean(itemId) && Boolean(navFocus && navFocus === itemId);

  if (itemId && adapter.resolvePage && !(cameFromSameItem && hasOriginPage)) {
    try {
      const resolvedPage = await adapter.resolvePage(itemId, origin, defaultLimit);
      if (resolvedPage && resolvedPage >= 1) {
        page = resolvedPage;
      }
    } catch {
      // Keep origin fallback page when offline or position API unavailable
    }
  }

  const outParams = adapter.buildSearchParams(origin, page, itemId);
  const qs = outParams.toString();
  return {
    to: `${route}${qs ? `?${qs}` : ''}`,
    focusId: itemId,
    page,
    state: { focusMediaId: itemId, focusId: itemId },
  };
}
