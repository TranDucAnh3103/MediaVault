import type {
  AdminJobsResponse,
  AdminSettingsResponse,
  AdminStorageResponse,
  ClientSettings,
  Collection,
  ComicItem,
  ComicPage,
  ComicPagesWindow,
  ComicPosition,
  ContinueWatchingItem,
  DriveImportBatch,
  ErrorEnvelope,
  HistoryPage,
  ImageItem,
  ImageListResponse,
  ImagePosition,
  JobItem,
  JobStats,
  ListComicsResponse,
  ListMediaResponse,
  MediaItem,
  MediaPosition,
  PlaybackDescriptor,
  ProgressRecord,
  RuntimeSettings,
  Tag,
  UnifiedSearchResponse,
  UploadCompleteResult,
  UploadSession,
  XCatalogBulkLinkResult,
  XCatalogDownloadRequest,
  XCatalogListResponse,
  XConfigInput,
  XConnectionStatus,
  XImportRequest,
  XScanRequest,
  XSessionImportRequest,
  XStatusResponse,
  XSyncJob,
} from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

export function resolveApiUrl(path: string): string {
  if (!path) return path;
  if (API_BASE && path.startsWith('/')) {
    return `${API_BASE}${path}`;
  }
  return path;
}

export function apiCredentialsMode(): RequestCredentials {
  return API_BASE ? 'include' : 'same-origin';
}

export class ApiError extends Error {
  status: number;
  code: string;
  requestId: string;

  constructor(status: number, code: string, message: string, requestId = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export class OfflineError extends Error {
  constructor(message = 'Network unreachable or browser is offline') {
    super(message);
    this.name = 'OfflineError';
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(resolveApiUrl(path), {
      ...init,
      credentials: apiCredentialsMode(),
      headers,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new OfflineError(err instanceof Error ? err.message : 'Network error');
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get('Content-Type') || '';
  if (!res.ok) {
    if (contentType.includes('application/json')) {
      try {
        const env = (await res.json()) as ErrorEnvelope;
        if (env?.error) {
          throw new ApiError(res.status, env.error.code, env.error.message, env.error.request_id);
        }
      } catch (e) {
        if (e instanceof ApiError) throw e;
      }
    }
    throw new ApiError(res.status, 'http_error', `Request failed with status ${res.status}`);
  }

  return (await res.json()) as T;
}

export const api = {
  getSession: () => apiFetch<{ authenticated: boolean; expires_at: string }>('/api/v1/auth/session'),
  getAuthMethods: () =>
    apiFetch<{ otp_enabled: boolean; password_enabled: boolean }>('/api/v1/auth/methods'),
  requestLoginOtp: (email: string) =>
    apiFetch<{ sent: boolean; request_ref?: string; expires_in_seconds: number; cooldown_seconds: number }>(
      '/api/v1/auth/otp/request',
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      },
    ),
  verifyLoginOtp: (email: string, code: string) =>
    apiFetch<{ authenticated: boolean; expires_at: string }>('/api/v1/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    }),
  bootstrapOwner: (password: string) =>
    apiFetch<{ bootstrapped: boolean }>('/api/v1/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  login: (password: string) =>
    apiFetch<{ authenticated: boolean; expires_at: string }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () => apiFetch<void>('/api/v1/auth/logout', { method: 'POST' }),

  listMedia: (params: {
    cursor?: string;
    page?: number;
    limit?: number;
    sort?: string;
    orientation?: 'landscape' | 'portrait' | '';
    collectionId?: string;
    tagId?: string;
    status?: string;
    thumbnailStatus?: string;
    favorite?: boolean;
    q?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params.cursor) sp.set('cursor', params.cursor);
    if (params.page) sp.set('page', String(params.page));
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.sort) sp.set('sort', params.sort);
    if (params.orientation) sp.set('orientation', params.orientation);
    if (params.collectionId) sp.set('collection_id', params.collectionId);
    if (params.tagId) sp.set('tag_id', params.tagId);
    if (params.status) sp.set('status', params.status);
    if (params.thumbnailStatus) sp.set('thumbnail_status', params.thumbnailStatus);
    if (params.favorite) sp.set('favorite', 'true');
    if (params.q) sp.set('q', params.q);
    return apiFetch<ListMediaResponse>(`/api/v1/media?${sp.toString()}`);
  },
  getMedia: (id: string) => apiFetch<MediaItem>(`/api/v1/media/${encodeURIComponent(id)}`),
  getRelatedMedia: (id: string, limit = 8) =>
    apiFetch<{ items: MediaItem[] }>(`/api/v1/media/${encodeURIComponent(id)}/related?limit=${limit}`),
  getMediaPosition: (
    id: string,
    params: {
      limit?: number;
      sort?: string;
      orientation?: 'landscape' | 'portrait' | '';
      collectionId?: string;
      tagId?: string;
      status?: string;
      thumbnailStatus?: string;
      favorite?: boolean;
      q?: string;
    },
  ) => {
    const sp = new URLSearchParams();
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.sort) sp.set('sort', params.sort);
    if (params.orientation) sp.set('orientation', params.orientation);
    if (params.collectionId) sp.set('collection_id', params.collectionId);
    if (params.tagId) sp.set('tag_id', params.tagId);
    if (params.status) sp.set('status', params.status);
    if (params.thumbnailStatus) sp.set('thumbnail_status', params.thumbnailStatus);
    if (params.favorite) sp.set('favorite', 'true');
    if (params.q) sp.set('q', params.q);
    return apiFetch<MediaPosition>(`/api/v1/media/${encodeURIComponent(id)}/position?${sp.toString()}`);
  },
  patchMedia: (id: string, body: { title?: string; description?: string; is_favorite?: boolean }) =>
    apiFetch<MediaItem>(`/api/v1/media/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteMedia: (id: string) =>
    apiFetch<void>(`/api/v1/media/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkDeleteMedia: (ids: string[]) =>
    apiFetch<{ deleted: number; failed: string[] }>('/api/v1/media/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  getPlayback: (id: string) => apiFetch<PlaybackDescriptor>(`/api/v1/media/${encodeURIComponent(id)}/playback`),
  requestRemux: (id: string) =>
    apiFetch<{ job: JobItem; deduped: boolean }>(`/api/v1/media/${encodeURIComponent(id)}/remux`, {
      method: 'POST',
    }),
  upsertProgress: (
    id: string,
    body: { position_ms: number; duration_ms?: number; watched_delta_ms?: number; event: 'progress' | 'pause' | 'ended' | 'restart' },
    keepalive = false,
  ) =>
    apiFetch<ProgressRecord>(`/api/v1/media/${encodeURIComponent(id)}/progress`, {
      method: 'PUT',
      body: JSON.stringify(body),
      keepalive,
    }),
  getContinueWatching: (limit = 12) =>
    apiFetch<{ items: ContinueWatchingItem[] }>(`/api/v1/progress/continue-watching?limit=${limit}`),
  getHistory: (cursor = '', limit = 24, type = '') => {
    const sp = new URLSearchParams({ limit: String(limit) });
    if (cursor) sp.set('cursor', cursor);
    if (type && type !== 'all') sp.set('type', type);
    return apiFetch<HistoryPage>(`/api/v1/history?${sp.toString()}`);
  },
  getHistoryPage: (page = 1, limit = 10, type = '') => {
    const sp = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (type && type !== 'all') sp.set('type', type);
    return apiFetch<HistoryPage>(`/api/v1/history?${sp.toString()}`);
  },
  recordViewHistory: (body: {
    item_type: 'video' | 'short' | 'comic' | 'image';
    item_id: string;
    last_page?: number;
    watched_ms?: number;
  }) =>
    apiFetch<{ recorded: boolean }>('/api/v1/history/record', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  clearHistory: (type = '') => {
    const sp = new URLSearchParams();
    if (type && type !== 'all') sp.set('type', type);
    const qs = sp.toString();
    return apiFetch<{ deleted: number }>(`/api/v1/history${qs ? `?${qs}` : ''}`, {
      method: 'DELETE',
    });
  },
  deleteHistoryItem: (id: string) =>
    apiFetch<void>(`/api/v1/history/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listCollections: () => apiFetch<{ items: Collection[] }>('/api/v1/collections'),
  createCollection: (body: { name: string; description: string; pinned: boolean }) =>
    apiFetch<Collection>('/api/v1/collections', { method: 'POST', body: JSON.stringify(body) }),
  updateCollection: (id: string, body: { name?: string; description?: string; pinned?: boolean }) =>
    apiFetch<Collection>(`/api/v1/collections/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteCollection: (id: string) =>
    apiFetch<void>(`/api/v1/collections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addCollectionItem: (collectionId: string, mediaId: string) =>
    apiFetch<void>(`/api/v1/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(mediaId)}`, {
      method: 'PUT',
    }),
  removeCollectionItem: (collectionId: string, mediaId: string) =>
    apiFetch<void>(`/api/v1/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(mediaId)}`, {
      method: 'DELETE',
    }),

  listTags: () => apiFetch<{ items: Tag[] }>('/api/v1/tags'),
  createTag: (name: string) => apiFetch<Tag>('/api/v1/tags', { method: 'POST', body: JSON.stringify({ name }) }),
  addMediaTag: (mediaId: string, tagId: string) =>
    apiFetch<void>(`/api/v1/media/${encodeURIComponent(mediaId)}/tags/${encodeURIComponent(tagId)}`, {
      method: 'PUT',
    }),
  removeMediaTag: (mediaId: string, tagId: string) =>
    apiFetch<void>(`/api/v1/media/${encodeURIComponent(mediaId)}/tags/${encodeURIComponent(tagId)}`, {
      method: 'DELETE',
    }),

  listActiveUploads: () => apiFetch<{ items: UploadSession[] }>('/api/v1/uploads'),
  createUpload: (body: {
    original_filename: string;
    title?: string;
    mime_type?: string;
    expected_size: number;
    duration_ms?: number;
  }) =>
    apiFetch<UploadSession>('/api/v1/uploads', { method: 'POST', body: JSON.stringify(body) }),
  getUpload: (id: string) => apiFetch<UploadSession>(`/api/v1/uploads/${encodeURIComponent(id)}`),
  completeUpload: (id: string) =>
    apiFetch<UploadCompleteResult>(`/api/v1/uploads/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  cancelUpload: (id: string) =>
    apiFetch<void>(`/api/v1/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  triggerScan: () => apiFetch<{ job: JobItem; deduped: boolean }>('/api/v1/admin/scan', { method: 'POST' }),
  getAdminJobs: (page = 1, limit = 10, status = '') => {
    const sp = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (status) sp.set('status', status);
    return apiFetch<AdminJobsResponse>(`/api/v1/admin/jobs?${sp.toString()}`);
  },
  clearAdminJobs: () => apiFetch<{ deleted: number }>('/api/v1/admin/jobs', { method: 'DELETE' }),
  retryJob: (id: string) => apiFetch<JobItem>(`/api/v1/admin/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  pauseJobs: () => apiFetch<JobStats>('/api/v1/admin/jobs/pause', { method: 'POST' }),
  resumeJobs: () => apiFetch<JobStats>('/api/v1/admin/jobs/resume', { method: 'POST' }),
  getAdminStorage: () => apiFetch<AdminStorageResponse>('/api/v1/admin/storage'),
  updateStorageQuota: (quotaGb: number) =>
    apiFetch<AdminStorageResponse>('/api/v1/admin/storage/quota', {
      method: 'PUT',
      body: JSON.stringify({ quota_gb: quotaGb }),
    }),

  createDriveImport: (body: { folder_url: string; collection_id?: string; api_key?: string }) =>
    apiFetch<DriveImportBatch>('/api/v1/imports/drive', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listDriveImports: () => apiFetch<{ items: DriveImportBatch[] }>('/api/v1/imports/drive'),
  getDriveImport: (id: string) =>
    apiFetch<DriveImportBatch>(`/api/v1/imports/drive/${encodeURIComponent(id)}`),
  cancelDriveImport: (id: string) =>
    apiFetch<DriveImportBatch>(`/api/v1/imports/drive/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  retryDriveImport: (id: string) =>
    apiFetch<DriveImportBatch>(`/api/v1/imports/drive/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  listComics: (params: {
    page?: number;
    limit?: number;
    sort?: string;
    favorite?: boolean;
    q?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params.page) sp.set('page', String(params.page));
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.sort) sp.set('sort', params.sort);
    if (params.favorite) sp.set('favorite', 'true');
    if (params.q) sp.set('q', params.q);
    return apiFetch<ListComicsResponse>(`/api/v1/comics?${sp.toString()}`);
  },
  createComic: (body: {
    title: string;
    description?: string;
    source_folder?: string;
    page_count?: number;
    total_size_bytes?: number;
    page_manifest?: string[];
  }) =>
    apiFetch<ComicItem>('/api/v1/comics', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadComicPages: (
    comicId: string,
    pages: Array<{ file: File; pageNumber: number }>,
  ) => {
    const formData = new FormData();
    for (const p of pages) {
      formData.append('files', p.file);
      formData.append('page_numbers', String(p.pageNumber));
    }
    return apiFetch<{ comic: ComicItem; added_pages: ComicPage[] }>(
      `/api/v1/comics/${encodeURIComponent(comicId)}/pages`,
      {
        method: 'POST',
        body: formData,
      },
    );
  },
  getComic: (id: string, opts?: { offset?: number; limit?: number }) => {
    const sp = new URLSearchParams();
    if (typeof opts?.offset === 'number' && opts.offset >= 0) {
      sp.set('offset', String(opts.offset));
    }
    if (typeof opts?.limit === 'number' && opts.limit > 0) {
      sp.set('limit', String(opts.limit));
    }
    const qs = sp.toString();
    return apiFetch<ComicItem>(`/api/v1/comics/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`);
  },
  listComicPages: (id: string, offset = 0, limit = 10) => {
    const sp = new URLSearchParams({
      offset: String(Math.max(0, offset)),
      limit: String(Math.max(1, limit)),
    });
    return apiFetch<ComicPagesWindow>(
      `/api/v1/comics/${encodeURIComponent(id)}/pages?${sp.toString()}`,
    );
  },
  patchComic: (
    id: string,
    body: { title?: string; description?: string; is_favorite?: boolean; cover_page_index?: number },
  ) =>
    apiFetch<ComicItem>(`/api/v1/comics/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  updateComicProgress: (id: string, lastReadPage: number) =>
    apiFetch<ComicItem>(`/api/v1/comics/${encodeURIComponent(id)}/progress`, {
      method: 'PUT',
      body: JSON.stringify({ last_read_page: lastReadPage }),
      keepalive: true,
    }),
  deleteComic: (id: string) =>
    apiFetch<void>(`/api/v1/comics/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkDeleteComics: (ids: string[]) =>
    apiFetch<{ deleted: number; failed: string[] }>('/api/v1/comics/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  deleteComicPage: (comicId: string, pageNumber: number) =>
    apiFetch<void>(
      `/api/v1/comics/${encodeURIComponent(comicId)}/pages/${encodeURIComponent(String(pageNumber))}`,
      { method: 'DELETE' },
    ),
  getComicPosition: (
    id: string,
    params: { limit?: number; sort?: string; favorite?: boolean; q?: string } = {},
  ) => {
    const sp = new URLSearchParams();
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.sort) sp.set('sort', params.sort);
    if (params.favorite) sp.set('favorite', 'true');
    if (params.q) sp.set('q', params.q);
    return apiFetch<ComicPosition>(`/api/v1/comics/${encodeURIComponent(id)}/position?${sp.toString()}`);
  },

  // Standalone Images & Shorts-style Viewer
  listImages: (params: { page?: number; limit?: number; sort?: string; favorite?: boolean; q?: string } = {}) => {
    const sp = new URLSearchParams();
    if (params.page) sp.set('page', String(params.page));
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.sort) sp.set('sort', params.sort);
    if (params.favorite) sp.set('favorite', 'true');
    if (params.q) sp.set('q', params.q);
    return apiFetch<ImageListResponse>(`/api/v1/images?${sp.toString()}`);
  },
  uploadImages: (files: File[], titles?: string[]) => {
    const formData = new FormData();
    files.forEach((f, idx) => {
      const title = titles?.[idx]?.trim();
      if (title) formData.append('titles', title);
      formData.append('files', f, f.name);
    });
    return apiFetch<{ items: ImageItem[]; skipped_duplicates?: number }>('/api/v1/images', {
      method: 'POST',
      body: formData,
    });
  },
  getImage: (id: string) => apiFetch<ImageItem>(`/api/v1/images/${encodeURIComponent(id)}`),
  getImagePosition: (
    id: string,
    params: { limit?: number; sort?: string; favorite?: boolean; q?: string } = {},
  ) => {
    const sp = new URLSearchParams();
    if (params.limit) sp.set('limit', String(params.limit));
    if (params.sort) sp.set('sort', params.sort);
    if (params.favorite) sp.set('favorite', 'true');
    if (params.q) sp.set('q', params.q);
    return apiFetch<ImagePosition>(`/api/v1/images/${encodeURIComponent(id)}/position?${sp.toString()}`);
  },
  patchImage: (id: string, body: { title?: string; description?: string; is_favorite?: boolean }) =>
    apiFetch<ImageItem>(`/api/v1/images/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteImage: (id: string) =>
    apiFetch<void>(`/api/v1/images/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkDeleteImages: (ids: string[]) =>
    apiFetch<{ deleted: number; failed: string[] }>('/api/v1/images/bulk-delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  // Unified Omni-Search
  searchAll: (
    q: string,
    opts: { type?: 'all' | 'video' | 'short' | 'comic' | 'image'; page?: number; limit?: number } = {},
    signal?: AbortSignal,
  ) => {
    const sp = new URLSearchParams();
    if (q) sp.set('q', q);
    if (opts.type) sp.set('type', opts.type);
    if (opts.page) sp.set('page', String(opts.page));
    if (opts.limit) sp.set('limit', String(opts.limit));
    return apiFetch<UnifiedSearchResponse>(`/api/v1/search/all?${sp.toString()}`, { signal });
  },

  // Runtime Settings
  getClientSettings: () => apiFetch<ClientSettings>('/api/v1/settings/client'),
  getAdminSettings: () => apiFetch<AdminSettingsResponse>('/api/v1/admin/settings'),
  updateAdminSettings: (body: RuntimeSettings) =>
    apiFetch<AdminSettingsResponse>('/api/v1/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  regenerateThumbnails: () =>
    apiFetch<{ queued_videos: number; cleared_caches: string[] }>('/api/v1/admin/thumbnails/regenerate', {
      method: 'POST',
    }),

  // X (Twitter) Integration
  getXStatus: () => apiFetch<XStatusResponse>('/api/v1/integrations/x/status'),
  updateXConfig: (body: XConfigInput) =>
    apiFetch<XConnectionStatus>('/api/v1/integrations/x/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  startXOAuth: () =>
    apiFetch<{ authorize_url: string; state: string }>('/api/v1/integrations/x/oauth/start', {
      method: 'POST',
    }),
  disconnectX: () =>
    apiFetch<{ disconnected: boolean }>('/api/v1/integrations/x/disconnect', {
      method: 'POST',
    }),
  triggerXSync: (source: 'bookmarks' | 'likes' | 'both' = 'both') =>
    apiFetch<XSyncJob>('/api/v1/integrations/x/sync', {
      method: 'POST',
      body: JSON.stringify({ source }),
    }),
  importFromX: (body: XImportRequest) =>
    apiFetch<XSyncJob>('/api/v1/integrations/x/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelXJob: (id: string) =>
    apiFetch<XSyncJob>(`/api/v1/integrations/x/jobs/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),
  importXSession: (body: XSessionImportRequest) =>
    apiFetch<{ connection: XConnectionStatus }>('/api/v1/integrations/x/session/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  verifyXSession: () =>
    apiFetch<{ connection: XConnectionStatus; valid: boolean; message?: string }>(
      '/api/v1/integrations/x/session/verify',
      { method: 'POST' },
    ),
  startXScan: (body: XScanRequest = {}) =>
    apiFetch<XSyncJob>('/api/v1/integrations/x/scan', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  importXCatalogJSON: (rawJSON: string) =>
    apiFetch<{ imported: number; skipped: number; total: number }>('/api/v1/integrations/x/catalog/import-json', {
      method: 'POST',
      body: JSON.stringify({ raw_json: rawJSON }),
    }),
  listXCatalog: (
    params: {
      media_type?: 'all' | 'video' | 'photo';
      source?: 'all' | 'bookmarks' | 'likes' | 'import';
      status?: 'all' | 'listed' | 'downloaded' | 'linked' | 'failed';
      long_only?: boolean;
      q?: string;
      page?: number;
      limit?: number;
    } = {},
  ) => {
    const sp = new URLSearchParams();
    if (params.media_type && params.media_type !== 'all') sp.set('media_type', params.media_type);
    if (params.source && params.source !== 'all') sp.set('source', params.source);
    if (params.status && params.status !== 'all') sp.set('status', params.status);
    if (params.long_only) sp.set('long_only', 'true');
    if (params.q) sp.set('q', params.q);
    if (params.page) sp.set('page', String(params.page));
    if (params.limit) sp.set('limit', String(params.limit));
    return apiFetch<XCatalogListResponse>(`/api/v1/integrations/x/catalog?${sp.toString()}`);
  },
  downloadXCatalogItems: (body: XCatalogDownloadRequest) =>
    apiFetch<XSyncJob>('/api/v1/integrations/x/catalog/download', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  linkXCatalogVideo: (id: string) =>
    apiFetch<{ media_id: string; watch_type: 'video' | 'short' }>(
      `/api/v1/integrations/x/catalog/${encodeURIComponent(id)}/link`,
      { method: 'POST' },
    ),
  linkXCatalogVideosBulk: (body: { ids?: string[]; all_listed?: boolean }) =>
    apiFetch<XCatalogBulkLinkResult>('/api/v1/integrations/x/catalog/link-bulk', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteXCatalogItem: (id: string) =>
    apiFetch<void>(`/api/v1/integrations/x/catalog/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  deleteXCatalogItemsBulk: (ids: string[]) =>
    apiFetch<{ deleted: number }>('/api/v1/integrations/x/catalog/delete-bulk', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  clearXCatalog: (resetSeen = false) =>
    apiFetch<{ cleared: boolean }>('/api/v1/integrations/x/catalog/clear', {
      method: 'POST',
      body: JSON.stringify({ reset_seen: resetSeen }),
    }),
};
