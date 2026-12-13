import type { UploadItemStatus } from '../api/uploader';

export const UPLOAD_SESSION_STORAGE_KEY = 'mediavault.upload.session.v1';
const UPLOAD_IDB_NAME = 'mediavault-upload-queue';
const UPLOAD_IDB_STORE = 'payloads';
const MAX_IDB_FILE_STORE_BYTES = 100 * 1024 * 1024;
const MAX_IDB_COMIC_STORE_FILES = 150;

export interface PersistedVideoUpload {
  localId: string;
  filename: string;
  title: string;
  expectedSize: number;
  sessionId?: string;
  offset: number;
  status: UploadItemStatus;
  errorMessage?: string;
  failedAt?: string;
  updatedAt: string;
}

export type PersistedComicStatus = 'queued' | 'uploading' | 'paused' | 'completed' | 'error' | 'cancelled';

export interface PersistedComicUpload {
  localId: string;
  title: string;
  sourceFolder: string;
  comicId?: string;
  totalPages: number;
  totalBytes: number;
  uploadedPages: number;
  uploadedBytes: number;
  status: PersistedComicStatus;
  errorMessage?: string;
  failedAt?: string;
  updatedAt: string;
}

export interface PersistedUploadSessionPayload {
  version: 1;
  videos: PersistedVideoUpload[];
  comics: PersistedComicUpload[];
}

export interface FileSystemPermissionDescriptorLike {
  mode?: 'read' | 'readwrite';
}

export interface FileSystemFileHandleLike {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  queryPermission?: (desc?: FileSystemPermissionDescriptorLike) => Promise<PermissionState>;
  requestPermission?: (desc?: FileSystemPermissionDescriptorLike) => Promise<PermissionState>;
}

export interface FileSystemDirectoryHandleLike {
  kind: 'directory';
  name: string;
  values: () => AsyncIterable<FileSystemFileHandleLike | FileSystemDirectoryHandleLike>;
  queryPermission?: (desc?: FileSystemPermissionDescriptorLike) => Promise<PermissionState>;
  requestPermission?: (desc?: FileSystemPermissionDescriptorLike) => Promise<PermissionState>;
}

export interface PickedVideoItem {
  file: File;
  handle?: FileSystemFileHandleLike;
}

export interface PickedComicFileItem {
  file: File;
  relativePath: string;
  handle?: FileSystemFileHandleLike;
}

type StoredPayloadRecord =
  | { kind: 'video-handle'; handle: FileSystemFileHandleLike }
  | { kind: 'video-file'; file: File }
  | {
      kind: 'comic-handles';
      entries: Array<{ handle: FileSystemFileHandleLike; relativePath: string }>;
    }
  | { kind: 'comic-files'; files: Array<{ file: File; relativePath: string }> };

function getSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore restricted/sandboxed storage errors.
  }
  return null;
}

export function loadUploadSession(): PersistedUploadSessionPayload {
  const storage = getSessionStorage();
  if (!storage) return { version: 1, videos: [], comics: [] };
  try {
    const raw = storage.getItem(UPLOAD_SESSION_STORAGE_KEY);
    if (!raw) return { version: 1, videos: [], comics: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedUploadSessionPayload>;
    if (!parsed || parsed.version !== 1) {
      return { version: 1, videos: [], comics: [] };
    }
    return {
      version: 1,
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
      comics: Array.isArray(parsed.comics) ? parsed.comics : [],
    };
  } catch {
    return { version: 1, videos: [], comics: [] };
  }
}

/**
 * Persists active/paused/failed queue entries in sessionStorage and prunes completed/cancelled entries.
 */
export function saveUploadSession(
  videos: PersistedVideoUpload[],
  comics: PersistedComicUpload[],
): void {
  const storage = getSessionStorage();
  if (!storage) return;

  const activeVideos = videos.filter((v) => v.status !== 'completed' && v.status !== 'cancelled');
  const activeComics = comics.filter((c) => c.status !== 'completed' && c.status !== 'cancelled');

  try {
    if (activeVideos.length === 0 && activeComics.length === 0) {
      storage.removeItem(UPLOAD_SESSION_STORAGE_KEY);
      return;
    }
    const payload: PersistedUploadSessionPayload = {
      version: 1,
      videos: activeVideos,
      comics: activeComics,
    };
    storage.setItem(UPLOAD_SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / restricted context errors.
  }
}

function openUploadDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(UPLOAD_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(UPLOAD_IDB_STORE)) {
          db.createObjectStore(UPLOAD_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(key: string, value: StoredPayloadRecord): Promise<void> {
  const db = await openUploadDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(UPLOAD_IDB_STORE, 'readwrite');
      tx.objectStore(UPLOAD_IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore QuotaExceededError or IDB unavailability gracefully.
  } finally {
    db.close();
  }
}

async function idbGet(key: string): Promise<StoredPayloadRecord | null> {
  const db = await openUploadDb();
  if (!db) return null;
  try {
    return await new Promise<StoredPayloadRecord | null>((resolve) => {
      const tx = db.transaction(UPLOAD_IDB_STORE, 'readonly');
      const req = tx.objectStore(UPLOAD_IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as StoredPayloadRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

async function idbDelete(key: string): Promise<void> {
  const db = await openUploadDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(UPLOAD_IDB_STORE, 'readwrite');
      tx.objectStore(UPLOAD_IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore IDB errors.
  } finally {
    db.close();
  }
}

export async function saveVideoPayload(
  localId: string,
  file: File,
  handle?: FileSystemFileHandleLike,
): Promise<void> {
  const key = `video:${localId}`;
  if (handle) {
    await idbPut(key, { kind: 'video-handle', handle });
    return;
  }
  if (file.size <= MAX_IDB_FILE_STORE_BYTES) {
    await idbPut(key, { kind: 'video-file', file });
  }
}

export async function saveComicPayload(
  localId: string,
  files: File[],
  handles?: Array<{ handle: FileSystemFileHandleLike; relativePath: string }>,
): Promise<void> {
  const key = `comic:${localId}`;
  try {
    if (handles && handles.length > 0) {
      await idbPut(key, { kind: 'comic-handles', entries: handles });
      return;
    }
    const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
    // Avoid cloning >100MB or very high page-count raw blobs into IndexedDB; keep live memory/handles instead.
    if (files.length > 0 && files.length <= MAX_IDB_COMIC_STORE_FILES && totalBytes <= MAX_IDB_FILE_STORE_BYTES) {
      const entries = files.map((file) => ({
        file,
        relativePath:
          (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
      }));
      await idbPut(key, { kind: 'comic-files', files: entries });
    }
  } catch {
    // Non-fatal if IndexedDB quota is exceeded on large comics
  }
}

export async function deleteVideoPayload(localId: string): Promise<void> {
  await idbDelete(`video:${localId}`);
}

export async function deleteComicPayload(localId: string): Promise<void> {
  await idbDelete(`comic:${localId}`);
}

export async function readHandlePermission(
  handle: FileSystemFileHandleLike,
  request = false,
): Promise<PermissionState> {
  try {
    if (handle.queryPermission) {
      const current = await handle.queryPermission({ mode: 'read' });
      if (current === 'granted') return 'granted';
    }
    if (request && handle.requestPermission) {
      return await handle.requestPermission({ mode: 'read' });
    }
    return handle.queryPermission ? await handle.queryPermission({ mode: 'read' }) : 'granted';
  } catch {
    return 'denied';
  }
}

export async function restoreVideoPayload(localId: string): Promise<{
  file?: File;
  handle?: FileSystemFileHandleLike;
  needsPermission?: boolean;
} | null> {
  const rec = await idbGet(`video:${localId}`);
  if (!rec) return null;

  if (rec.kind === 'video-file') {
    return { file: rec.file };
  }
  if (rec.kind === 'video-handle') {
    const perm = await readHandlePermission(rec.handle, false);
    if (perm === 'granted') {
      try {
        const file = await rec.handle.getFile();
        return { file, handle: rec.handle };
      } catch {
        return { handle: rec.handle, needsPermission: true };
      }
    }
    return { handle: rec.handle, needsPermission: true };
  }
  return null;
}

export function attachRelativePath(file: File, relativePath: string): File {
  try {
    Object.defineProperty(file, 'webkitRelativePath', {
      value: relativePath,
      configurable: true,
    });
  } catch {
    // Fallback if non-configurable.
  }
  return file;
}

export async function restoreComicPayload(localId: string): Promise<{
  files?: File[];
  handles?: Array<{ handle: FileSystemFileHandleLike; relativePath: string }>;
  needsPermission?: boolean;
} | null> {
  const rec = await idbGet(`comic:${localId}`);
  if (!rec) return null;

  if (rec.kind === 'comic-files') {
    const files = rec.files.map((item) => attachRelativePath(item.file, item.relativePath));
    return { files };
  }
  if (rec.kind === 'comic-handles' && rec.entries.length > 0) {
    const perm = await readHandlePermission(rec.entries[0].handle, false);
    if (perm === 'granted') {
      try {
        const files = await Promise.all(
          rec.entries.map(async (item) => {
            const f = await item.handle.getFile();
            return attachRelativePath(f, item.relativePath);
          }),
        );
        return { files, handles: rec.entries };
      } catch {
        return { handles: rec.entries, needsPermission: true };
      }
    }
    return { handles: rec.entries, needsPermission: true };
  }
  return null;
}

type WindowWithPickers = Window & {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
  }) => Promise<FileSystemFileHandleLike[]>;
  showDirectoryPicker?: () => Promise<FileSystemDirectoryHandleLike>;
};

export function supportsFileSystemFilePicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as WindowWithPickers).showOpenFilePicker === 'function'
  );
}

export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as WindowWithPickers).showDirectoryPicker === 'function'
  );
}

export async function pickVideoFilesWithHandles(): Promise<PickedVideoItem[] | 'aborted' | null> {
  if (!supportsFileSystemFilePicker()) return null;
  const picker = (window as WindowWithPickers).showOpenFilePicker!;
  try {
    const handles = await picker({
      multiple: true,
      types: [
        {
          description: 'Video files',
          accept: {
            'video/*': ['.mp4', '.mkv', '.webm', '.mov', '.m4v', '.avi'],
          },
        },
      ],
    });
    const items = await Promise.all(
      handles.map(async (handle) => ({
        file: await handle.getFile(),
        handle,
      })),
    );
    return items;
  } catch (err) {
    if ((err instanceof DOMException || err instanceof Error) && err.name === 'AbortError') {
      return 'aborted';
    }
    return null;
  }
}

const ALLOWED_COMIC_IMAGE_RE = /\.(jpg|jpeg|png|webp|gif|avif)$/i;

async function collectDirectoryFiles(
  dirHandle: FileSystemDirectoryHandleLike,
  prefix: string,
  out: PickedComicFileItem[],
  depth = 0,
): Promise<void> {
  if (depth > 8) return;
  for await (const entry of dirHandle.values()) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'file') {
      if (!entry.name.startsWith('.') && ALLOWED_COMIC_IMAGE_RE.test(entry.name)) {
        const file = await entry.getFile();
        attachRelativePath(file, rel);
        out.push({ file, relativePath: rel, handle: entry });
      }
    } else if (entry.kind === 'directory') {
      await collectDirectoryFiles(entry, rel, out, depth + 1);
    }
  }
}

export async function pickComicDirectoryWithHandles(): Promise<
  PickedComicFileItem[] | 'aborted' | null
> {
  if (!supportsDirectoryPicker()) return null;
  const picker = (window as WindowWithPickers).showDirectoryPicker!;
  try {
    const rootHandle = await picker();
    const collected: PickedComicFileItem[] = [];
    await collectDirectoryFiles(rootHandle, rootHandle.name, collected);
    return collected;
  } catch (err) {
    if ((err instanceof DOMException || err instanceof Error) && err.name === 'AbortError') {
      return 'aborted';
    }
    return null;
  }
}
