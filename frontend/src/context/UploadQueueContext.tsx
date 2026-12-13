import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, OfflineError, api } from '../api/client';
import type { UploadSession } from '../api/types';
import {
  ResumableUploader,
  type ResumableUploaderOptions,
  type UploadProgressSnapshot,
} from '../api/uploader';
import { groupComicFilesByFolder, type ParsedComicFolder } from '../utils/comicFolderParser';
import { abortableDelay, retryWithBackoff } from '../utils/retry';
import {
  deleteComicPayload,
  deleteVideoPayload,
  loadUploadSession,
  readHandlePermission,
  restoreComicPayload,
  restoreVideoPayload,
  saveComicPayload,
  saveUploadSession,
  saveVideoPayload,
  type FileSystemFileHandleLike,
  type PersistedComicUpload,
  type PersistedVideoUpload,
} from '../utils/uploadSessionStore';
import { useClientSettings } from './SettingsContext';

const DEFAULT_RETRY_CONFIG: ResumableUploaderOptions = {
  maxRetries: 4,
  baseDelayMs: 800,
  maxDelayMs: 8000,
};

export type UploadMode = 'drive' | 'local' | 'comics' | 'smart' | 'x';

export interface ImageUploadEntry {
  localId: string;
  files: File[];
  titles: string[];
  totalFiles: number;
  uploadedFiles: number;
  totalBytes: number;
  status: 'queued' | 'uploading' | 'completed' | 'error';
  errorMessage?: string;
}

export interface UploadQueueEntry {
  localId: string;
  file?: File;
  filename: string;
  expectedSize: number;
  title: string;
  snapshot: UploadProgressSnapshot;
  failedAt?: string;
  needsPermission?: boolean;
  needsRelink?: boolean;
}

export type ComicEntryStatus = 'queued' | 'uploading' | 'paused' | 'completed' | 'error' | 'cancelled';

export interface ComicUploadEntry {
  localId: string;
  folder: ParsedComicFolder;
  title: string;
  totalPages: number;
  status: ComicEntryStatus;
  comicId?: string;
  uploadedPages: number;
  uploadedBytes: number;
  retryAttempt?: number;
  errorMessage?: string;
  failedAt?: string;
  needsPermission?: boolean;
  needsRelink?: boolean;
}

const COMIC_BATCH_MAX_FILES = 4;
const COMIC_BATCH_MAX_BYTES = 4 * 1024 * 1024;

function serializeVideoEntries(list: UploadQueueEntry[]): PersistedVideoUpload[] {
  const now = new Date().toISOString();
  return list
    .filter((e) => e.snapshot.status !== 'completed' && e.snapshot.status !== 'cancelled')
    .map((e) => ({
      localId: e.localId,
      filename: e.filename,
      title: e.title,
      expectedSize: e.expectedSize,
      sessionId: e.snapshot.sessionId,
      offset: e.snapshot.offset,
      status: e.snapshot.status,
      errorMessage: e.snapshot.errorMessage,
      failedAt: e.snapshot.status === 'error' ? e.failedAt || now : undefined,
      updatedAt: now,
    }));
}

function serializeComicEntries(list: ComicUploadEntry[]): PersistedComicUpload[] {
  const now = new Date().toISOString();
  return list
    .filter((e) => e.status !== 'completed' && e.status !== 'cancelled')
    .map((e) => ({
      localId: e.localId,
      title: e.title,
      sourceFolder: e.folder.sourceFolder,
      comicId: e.comicId,
      totalPages: e.totalPages,
      totalBytes: e.folder.totalBytes,
      uploadedPages: e.uploadedPages,
      uploadedBytes: e.uploadedBytes,
      status: e.status,
      errorMessage: e.errorMessage,
      failedAt: e.status === 'error' ? e.failedAt || now : undefined,
      updatedAt: now,
    }));
}

interface UploadQueueContextValue {
  uploadMode: UploadMode;
  setUploadMode: (mode: UploadMode) => void;
  entries: UploadQueueEntry[];
  orphanedSessions: UploadSession[];
  activeEntry: UploadQueueEntry | null;
  queuedCount: number;
  pendingTotalCount: number;
  completedCount: number;
  failedCount: number;
  hasPausedBlocker: boolean;
  addFiles: (fileList: FileList | File[] | null, handles?: FileSystemFileHandleLike[]) => void;
  pauseEntry: (localId: string) => void;
  pauseEntries: (localIds: string[]) => void;
  resumeOrRetryEntry: (localId: string) => void;
  resumeEntries: (localIds: string[]) => void;
  retryAllFailed: () => void;
  cancelEntry: (localId: string) => Promise<void>;
  cancelEntries: (localIds: string[]) => Promise<void>;
  clearFinished: () => void;
  refreshOrphanedSessions: () => Promise<void>;
  cancelOrphanedSession: (sessionId: string) => Promise<void>;

  comicEntries: ComicUploadEntry[];
  activeComicEntry: ComicUploadEntry | null;
  comicUploading: boolean;
  comicPendingCount: number;
  comicQueuedCount: number;
  comicCompletedCount: number;
  comicFailedCount: number;
  totalPendingCount: number;
  addComicFolders: (
    fileList: FileList | File[] | null,
    fallbackTitle?: string,
    handleEntries?: Array<{ handle: FileSystemFileHandleLike; relativePath: string }>,
  ) => void;
  updateComicTitle: (localId: string, title: string) => void;
  startComicQueue: () => void;
  pauseComicEntry: (localId: string) => void;
  pauseComicEntries: (localIds: string[]) => void;
  resumeComicEntry: (localId: string) => void;
  resumeComicEntries: (localIds: string[]) => void;
  retryAllFailedComics: () => void;
  cancelOrRemoveComicEntry: (localId: string) => void;
  cancelOrRemoveComicEntries: (localIds: string[]) => void;
  clearFinishedComics: () => void;

  imageEntries: ImageUploadEntry[];
  imageUploading: boolean;
  imagePendingCount: number;
  enqueueImages: (files: File[], opts?: { autoStart?: boolean; titles?: string[] }) => void;
  clearFinishedImages: () => void;
}

const UploadQueueContext = createContext<UploadQueueContextValue | null>(null);

const NOOP_QUEUE_VALUE: UploadQueueContextValue = {
  uploadMode: 'drive',
  setUploadMode: () => {},
  entries: [],
  orphanedSessions: [],
  activeEntry: null,
  queuedCount: 0,
  pendingTotalCount: 0,
  completedCount: 0,
  failedCount: 0,
  hasPausedBlocker: false,
  addFiles: () => {},
  pauseEntry: () => {},
  pauseEntries: () => {},
  resumeOrRetryEntry: () => {},
  resumeEntries: () => {},
  retryAllFailed: () => {},
  cancelEntry: async () => {},
  cancelEntries: async () => {},
  clearFinished: () => {},
  refreshOrphanedSessions: async () => {},
  cancelOrphanedSession: async () => {},
  comicEntries: [],
  activeComicEntry: null,
  comicUploading: false,
  comicPendingCount: 0,
  comicQueuedCount: 0,
  comicCompletedCount: 0,
  comicFailedCount: 0,
  totalPendingCount: 0,
  addComicFolders: () => {},
  updateComicTitle: () => {},
  startComicQueue: () => {},
  pauseComicEntry: () => {},
  pauseComicEntries: () => {},
  resumeComicEntry: () => {},
  resumeComicEntries: () => {},
  retryAllFailedComics: () => {},
  cancelOrRemoveComicEntry: () => {},
  cancelOrRemoveComicEntries: () => {},
  clearFinishedComics: () => {},
  imageEntries: [],
  imageUploading: false,
  imagePendingCount: 0,
  enqueueImages: () => {},
  clearFinishedImages: () => {},
};

export function UploadQueueProvider({
  children,
  retryConfig,
}: {
  children: React.ReactNode;
  retryConfig?: ResumableUploaderOptions;
}) {
  const { settings } = useClientSettings();
  const comicBatchMaxFilesRef = useRef(settings.comic_upload_batch_files || COMIC_BATCH_MAX_FILES);
  const comicBatchMaxBytesRef = useRef((settings.comic_upload_batch_mb || 16) * 1024 * 1024);
  comicBatchMaxFilesRef.current = settings.comic_upload_batch_files || COMIC_BATCH_MAX_FILES;
  comicBatchMaxBytesRef.current = (settings.comic_upload_batch_mb || 16) * 1024 * 1024;
  const effectiveRetryConfig = useMemo<ResumableUploaderOptions>(
    () => ({
      maxRetries: retryConfig?.maxRetries ?? DEFAULT_RETRY_CONFIG.maxRetries,
      baseDelayMs: retryConfig?.baseDelayMs ?? DEFAULT_RETRY_CONFIG.baseDelayMs,
      maxDelayMs: retryConfig?.maxDelayMs ?? DEFAULT_RETRY_CONFIG.maxDelayMs,
    }),
    [retryConfig?.maxRetries, retryConfig?.baseDelayMs, retryConfig?.maxDelayMs],
  );
  const initialSessionRef = useRef(loadUploadSession());
  const autoRunVideoIdsRef = useRef<Set<string>>(
    new Set(
      initialSessionRef.current.videos
        .filter(
          (v) =>
            v.status === 'queued' || v.status === 'uploading' || v.status === 'finalizing',
        )
        .map((v) => v.localId),
    ),
  );
  const autoRunComicIdsRef = useRef<Set<string>>(
    new Set(
      initialSessionRef.current.comics
        .filter((c) => c.status === 'queued' || c.status === 'uploading')
        .map((c) => c.localId),
    ),
  );

  const initialVideoEntries = useMemo<UploadQueueEntry[]>(
    () =>
      initialSessionRef.current.videos.map((v) => ({
        localId: v.localId,
        filename: v.filename,
        expectedSize: v.expectedSize,
        title: v.title,
        failedAt: v.failedAt,
        needsRelink: false,
        snapshot: {
          sessionId: v.sessionId,
          offset: v.offset,
          expectedSize: v.expectedSize,
          status: v.status === 'error' ? 'error' : 'paused',
          errorMessage: v.errorMessage,
        },
      })),
    [],
  );

  const initialComicEntries = useMemo<ComicUploadEntry[]>(
    () =>
      initialSessionRef.current.comics.map((c) => ({
        localId: c.localId,
        folder: {
          id: `restored-${c.localId}`,
          title: c.title,
          sourceFolder: c.sourceFolder,
          files: [],
          totalBytes: c.totalBytes,
        },
        title: c.title,
        totalPages: c.totalPages,
        status: c.status === 'error' ? 'error' : 'paused',
        comicId: c.comicId,
        uploadedPages: c.uploadedPages,
        uploadedBytes: c.uploadedBytes,
        errorMessage: c.errorMessage,
        failedAt: c.failedAt,
        needsRelink: false,
      })),
    [],
  );

  const [uploadMode, setUploadMode] = useState<UploadMode>(() =>
    initialSessionRef.current.videos.length > 0
      ? 'local'
      : initialSessionRef.current.comics.length > 0
        ? 'comics'
        : 'drive',
  );
  const [entries, setEntries] = useState<UploadQueueEntry[]>(initialVideoEntries);
  const [orphanedSessions, setOrphanedSessions] = useState<UploadSession[]>([]);

  const entriesRef = useRef<UploadQueueEntry[]>(initialVideoEntries);
  const uploadersRef = useRef<Map<string, ResumableUploader>>(new Map());
  const videoHandlesRef = useRef<Map<string, FileSystemFileHandleLike>>(new Map());
  const activeLocalIdRef = useRef<string | null>(null);
  const pumpRef = useRef<() => void>(() => {});

  const [comicEntries, setComicEntries] = useState<ComicUploadEntry[]>(initialComicEntries);
  const [comicUploading, setComicUploading] = useState(false);
  const comicEntriesRef = useRef<ComicUploadEntry[]>(initialComicEntries);
  const comicHandlesRef = useRef<
    Map<string, Array<{ handle: FileSystemFileHandleLike; relativePath: string }>>
  >(new Map());
  const comicLoopRunningRef = useRef(false);
  const comicControlRef = useRef<Record<string, 'paused' | 'cancelled'>>({});
  const comicAbortRef = useRef<Record<string, AbortController>>({});

  // Synchronous ref + sessionStorage updates so queue state persists cleanly across F5 reloads.
  const commitEntries = useCallback(
    (updater: (prev: UploadQueueEntry[]) => UploadQueueEntry[]) => {
      const next = updater(entriesRef.current).map((entry) => {
        if (entry.snapshot.status === 'error') {
          return entry.failedAt ? entry : { ...entry, failedAt: new Date().toISOString() };
        }
        return entry.failedAt ? { ...entry, failedAt: undefined } : entry;
      });
      entriesRef.current = next;
      setEntries(next);
      for (const entry of next) {
        if (entry.snapshot.status === 'completed' || entry.snapshot.status === 'cancelled') {
          videoHandlesRef.current.delete(entry.localId);
          void deleteVideoPayload(entry.localId);
        }
      }
      saveUploadSession(serializeVideoEntries(next), serializeComicEntries(comicEntriesRef.current));
    },
    [],
  );

  const commitComicEntries = useCallback(
    (updater: (prev: ComicUploadEntry[]) => ComicUploadEntry[]) => {
      const next = updater(comicEntriesRef.current).map((entry) => {
        if (entry.status === 'error') {
          return entry.failedAt ? entry : { ...entry, failedAt: new Date().toISOString() };
        }
        return entry.failedAt ? { ...entry, failedAt: undefined } : entry;
      });
      comicEntriesRef.current = next;
      setComicEntries(next);
      for (const entry of next) {
        if (entry.status === 'completed' || entry.status === 'cancelled') {
          comicHandlesRef.current.delete(entry.localId);
          void deleteComicPayload(entry.localId);
        }
      }
      saveUploadSession(serializeVideoEntries(entriesRef.current), serializeComicEntries(next));
    },
    [],
  );

  const refreshOrphanedSessions = useCallback(async () => {
    try {
      const res = await api.listActiveUploads();
      const knownSessionIds = new Set(
        entriesRef.current
          .map((entry) => entry.snapshot.sessionId)
          .filter((sid): sid is string => Boolean(sid)),
      );
      const orphans = (res.items || []).filter((sess) => !knownSessionIds.has(sess.id));
      setOrphanedSessions(orphans);
    } catch {
      // Ignore transient polling failures
    }
  }, []);

  const pumpQueue = useCallback(() => {
    if (activeLocalIdRef.current !== null) return;

    const current = entriesRef.current;
    if (
      current.some(
        (entry) => entry.snapshot.status === 'uploading' || entry.snapshot.status === 'finalizing',
      )
    ) {
      return;
    }

    if (
      current.some(
        (entry) => entry.snapshot.status === 'paused' && Boolean(entry.snapshot.sessionId),
      )
    ) {
      return;
    }

    const nextEntry = current.find((entry) => entry.snapshot.status === 'queued');
    if (!nextEntry) return;

    const uploader = uploadersRef.current.get(nextEntry.localId);
    if (!uploader) return;

    activeLocalIdRef.current = nextEntry.localId;
    commitEntries((prev) =>
      prev.map((entry) =>
        entry.localId === nextEntry.localId
          ? { ...entry, snapshot: { ...entry.snapshot, status: 'uploading', errorMessage: undefined } }
          : entry,
      ),
    );

    void uploader.startOrResume().finally(() => {
      if (activeLocalIdRef.current === nextEntry.localId) {
        activeLocalIdRef.current = null;
      }
      void refreshOrphanedSessions();
      pumpRef.current();
    });
  }, [commitEntries, refreshOrphanedSessions]);

  pumpRef.current = pumpQueue;

  const buildUploader = useCallback(
    (
      localId: string,
      file: File,
      title: string,
      sessionId?: string,
      offset = 0,
    ): ResumableUploader => {
      const uploader = new ResumableUploader(
        file,
        title,
        (snap) => {
          commitEntries((prev) =>
            prev.map((entry) => (entry.localId === localId ? { ...entry, snapshot: snap } : entry)),
          );
        },
        {
          ...effectiveRetryConfig,
          initialSessionId: sessionId,
          initialOffset: offset,
        },
      );
      uploadersRef.current.set(localId, uploader);
      return uploader;
    },
    [commitEntries, effectiveRetryConfig],
  );

  const addFiles = useCallback(
    (fileList: FileList | File[] | null, handles?: FileSystemFileHandleLike[]) => {
      if (!fileList) return;
      const incoming = Array.isArray(fileList) ? fileList : Array.from(fileList);
      if (incoming.length === 0) return;

      const updatedIds = new Set<string>();
      const newEntries: UploadQueueEntry[] = [];
      const existingSignatures = new Set(
        entriesRef.current
          .filter((entry) => entry.snapshot.status !== 'cancelled' && !entry.needsRelink)
          .map((entry) => `${entry.filename.toLowerCase()}::${entry.expectedSize}`),
      );

      incoming.forEach((file, idx) => {
        const handle = handles?.[idx];
        const relinkTarget = entriesRef.current.find(
          (entry) =>
            !updatedIds.has(entry.localId) &&
            entry.needsRelink &&
            entry.filename === file.name &&
            entry.expectedSize === file.size,
        );

        if (relinkTarget) {
          updatedIds.add(relinkTarget.localId);
          buildUploader(
            relinkTarget.localId,
            file,
            relinkTarget.title,
            relinkTarget.snapshot.sessionId,
            relinkTarget.snapshot.offset,
          );
          if (handle) {
            videoHandlesRef.current.set(relinkTarget.localId, handle);
          }
          void saveVideoPayload(relinkTarget.localId, file, handle);
          return;
        }

        const fileSig = `${file.name.toLowerCase()}::${file.size}`;
        if (existingSignatures.has(fileSig)) {
          return;
        }
        existingSignatures.add(fileSig);

        const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const title = file.name.replace(/\.[^/.]+$/, '') || file.name;
        buildUploader(localId, file, title);
        if (handle) {
          videoHandlesRef.current.set(localId, handle);
        }
        void saveVideoPayload(localId, file, handle);

        newEntries.push({
          localId,
          file,
          filename: file.name,
          expectedSize: file.size,
          title,
          snapshot: {
            offset: 0,
            expectedSize: file.size,
            status: 'queued',
          },
        });
      });

      const fileByRelinkId = new Map<string, File>();
      if (updatedIds.size > 0) {
        let cursorIdx = 0;
        for (const id of updatedIds) {
          while (cursorIdx < incoming.length) {
            const candidate = incoming[cursorIdx++];
            const target = entriesRef.current.find((e) => e.localId === id);
            if (target && target.filename === candidate.name && target.expectedSize === candidate.size) {
              fileByRelinkId.set(id, candidate);
              break;
            }
          }
        }
      }

      setUploadMode('local');
      commitEntries((prev) => {
        const patched = prev.map((entry) => {
          const relinkedFile = fileByRelinkId.get(entry.localId);
          if (!relinkedFile) return entry;
          return {
            ...entry,
            file: relinkedFile,
            needsRelink: false,
            needsPermission: false,
            snapshot: {
              ...entry.snapshot,
              status: 'queued' as const,
              errorMessage: undefined,
            },
          };
        });
        return [...patched, ...newEntries];
      });
      pumpQueue();
    },
    [buildUploader, commitEntries, pumpQueue],
  );

  const pauseEntry = useCallback((localId: string) => {
    uploadersRef.current.get(localId)?.pause();
  }, []);

  const pauseEntries = useCallback(
    (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);
      for (const localId of localIds) {
        uploadersRef.current.get(localId)?.pause();
      }
      commitEntries((prev) =>
        prev.map((entry) =>
          idSet.has(entry.localId) && entry.snapshot.status === 'queued'
            ? { ...entry, snapshot: { ...entry.snapshot, status: 'paused' } }
            : entry,
        ),
      );
    },
    [commitEntries],
  );

  const unlockPendingVideoHandles = useCallback(
    async (targetIds: string[]): Promise<void> => {
      for (const localId of targetIds) {
        const entry = entriesRef.current.find((e) => e.localId === localId);
        if (!entry || entry.file) continue;
        const handle = videoHandlesRef.current.get(localId);
        if (!handle) continue;
        const perm = await readHandlePermission(handle, true);
        if (perm !== 'granted') continue;
        try {
          const file = await handle.getFile();
          buildUploader(localId, file, entry.title, entry.snapshot.sessionId, entry.snapshot.offset);
          commitEntries((prev) =>
            prev.map((item) =>
              item.localId === localId
                ? { ...item, file, needsPermission: false, needsRelink: false }
                : item,
            ),
          );
        } catch {
          commitEntries((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, needsPermission: false, needsRelink: true } : item,
            ),
          );
        }
      }
    },
    [buildUploader, commitEntries],
  );

  const resumeOrRetryEntry = useCallback(
    (localId: string) => {
      const target = entriesRef.current.find((e) => e.localId === localId);
      if (!target) return;

      const blockedByOtherPaused = entriesRef.current.some(
        (e) =>
          e.localId !== localId &&
          e.snapshot.status === 'paused' &&
          Boolean(e.snapshot.sessionId),
      );
      if (blockedByOtherPaused) {
        commitEntries((prev) =>
          prev.map((entry) =>
            entry.localId === localId
              ? {
                  ...entry,
                  snapshot: {
                    ...entry.snapshot,
                    errorMessage:
                      'Đang có một video khác đang Tạm dừng. Hãy Tiếp tục hoặc Hủy video đó trước.',
                  },
                }
              : entry,
          ),
        );
        return;
      }

      if (target.needsRelink) return;

      const finishResume = () => {
        const refreshed = entriesRef.current.find((e) => e.localId === localId);
        if (!refreshed || !uploadersRef.current.has(localId)) return;
        commitEntries((prev) =>
          prev.map((entry) =>
            entry.localId === localId
              ? {
                  ...entry,
                  snapshot: { ...entry.snapshot, status: 'queued', errorMessage: undefined },
                }
              : entry,
          ),
        );
        pumpQueue();
      };

      if (!target.file && target.needsPermission) {
        void unlockPendingVideoHandles([localId]).then(finishResume);
        return;
      }
      finishResume();
    },
    [commitEntries, pumpQueue, unlockPendingVideoHandles],
  );

  const retryAllFailed = useCallback(() => {
    const failedIds = entriesRef.current
      .filter((e) => e.snapshot.status === 'error' && !e.needsRelink)
      .map((e) => e.localId);
    const needPermIds = entriesRef.current
      .filter((e) => e.snapshot.status === 'error' && e.needsPermission && !e.file)
      .map((e) => e.localId);

    const run = () => {
      commitEntries((prev) =>
        prev.map((entry) =>
          failedIds.includes(entry.localId) && uploadersRef.current.has(entry.localId)
            ? {
                ...entry,
                snapshot: { ...entry.snapshot, status: 'queued', errorMessage: undefined },
              }
            : entry,
        ),
      );
      pumpQueue();
    };

    if (needPermIds.length > 0) {
      void unlockPendingVideoHandles(needPermIds).then(run);
      return;
    }
    run();
  }, [commitEntries, pumpQueue, unlockPendingVideoHandles]);

  const resumeEntries = useCallback(
    (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);
      const needPermIds = entriesRef.current
        .filter(
          (e) =>
            idSet.has(e.localId) &&
            (e.snapshot.status === 'paused' || e.snapshot.status === 'error') &&
            e.needsPermission &&
            !e.file,
        )
        .map((e) => e.localId);

      const run = () => {
        commitEntries((prev) =>
          prev.map((entry) =>
            idSet.has(entry.localId) &&
            uploadersRef.current.has(entry.localId) &&
            (entry.snapshot.status === 'paused' || entry.snapshot.status === 'error')
              ? {
                  ...entry,
                  snapshot: { ...entry.snapshot, status: 'queued', errorMessage: undefined },
                }
              : entry,
          ),
        );
        pumpQueue();
      };

      if (needPermIds.length > 0) {
        void unlockPendingVideoHandles(needPermIds).then(run);
        return;
      }
      run();
    },
    [commitEntries, pumpQueue, unlockPendingVideoHandles],
  );

  const cancelEntry = useCallback(
    async (localId: string) => {
      const target = entriesRef.current.find((e) => e.localId === localId);
      const uploader = uploadersRef.current.get(localId);
      if (uploader) {
        try {
          await uploader.cancel();
        } catch {
          commitEntries((prev) =>
            prev.map((entry) =>
              entry.localId === localId
                ? {
                    ...entry,
                    snapshot: {
                      ...entry.snapshot,
                      status: 'error',
                      errorMessage: 'Không hủy được phiên tải trên máy chủ. Hãy thử lại.',
                    },
                  }
                : entry,
            ),
          );
          return;
        }
      } else {
        if (target?.snapshot.sessionId) {
          try {
            await api.cancelUpload(target.snapshot.sessionId);
          } catch (err) {
            if (!(err instanceof ApiError && err.status === 404)) {
              commitEntries((prev) =>
                prev.map((entry) =>
                  entry.localId === localId
                    ? {
                        ...entry,
                        snapshot: {
                          ...entry.snapshot,
                          status: 'error',
                          errorMessage: 'Không hủy được phiên tải trên máy chủ. Hãy thử lại.',
                        },
                      }
                    : entry,
                ),
              );
              return;
            }
          }
        }
        commitEntries((prev) =>
          prev.map((entry) =>
            entry.localId === localId
              ? { ...entry, snapshot: { ...entry.snapshot, status: 'cancelled' } }
              : entry,
          ),
        );
      }
      if (activeLocalIdRef.current === localId) {
        activeLocalIdRef.current = null;
      }
      void refreshOrphanedSessions();
      pumpQueue();
    },
    [commitEntries, pumpQueue, refreshOrphanedSessions],
  );

  const cancelEntries = useCallback(
    async (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);

      // Mark entries without an active uploader as cancelled immediately and clean up any orphaned server sessionId.
      const restoredSessionIdsToCancel: string[] = [];
      commitEntries((prev) =>
        prev.map((entry) => {
          if (!idSet.has(entry.localId)) return entry;
          if (entry.snapshot.status === 'completed' || entry.snapshot.status === 'cancelled') return entry;
          if (!uploadersRef.current.has(entry.localId)) {
            if (entry.snapshot.sessionId) {
              restoredSessionIdsToCancel.push(entry.snapshot.sessionId);
            }
            return { ...entry, snapshot: { ...entry.snapshot, status: 'cancelled' } };
          }
          return entry;
        }),
      );

      for (const sid of restoredSessionIdsToCancel) {
        await api.cancelUpload(sid).catch(() => {});
      }

      for (const localId of localIds) {
        const uploader = uploadersRef.current.get(localId);
        if (!uploader) continue;
        try {
          await uploader.cancel();
        } catch {
          commitEntries((prev) =>
            prev.map((entry) =>
              entry.localId === localId
                ? {
                    ...entry,
                    snapshot: {
                      ...entry.snapshot,
                      status: 'error',
                      errorMessage: 'Không hủy được phiên tải trên máy chủ. Hãy thử lại.',
                    },
                  }
                : entry,
            ),
          );
        }
        if (activeLocalIdRef.current === localId) {
          activeLocalIdRef.current = null;
        }
      }

      void refreshOrphanedSessions();
      pumpQueue();
    },
    [commitEntries, pumpQueue, refreshOrphanedSessions],
  );

  const clearFinished = useCallback(() => {
    const remaining: UploadQueueEntry[] = [];
    for (const entry of entriesRef.current) {
      if (entry.snapshot.status === 'completed' || entry.snapshot.status === 'cancelled') {
        uploadersRef.current.delete(entry.localId);
        videoHandlesRef.current.delete(entry.localId);
      } else {
        remaining.push(entry);
      }
    }
    entriesRef.current = remaining;
    setEntries(remaining);
    saveUploadSession(serializeVideoEntries(remaining), serializeComicEntries(comicEntriesRef.current));
  }, []);

  const cancelOrphanedSession = useCallback(
    async (sessionId: string) => {
      try {
        await api.cancelUpload(sessionId);
      } finally {
        await refreshOrphanedSessions();
        pumpQueue();
      }
    },
    [pumpQueue, refreshOrphanedSessions],
  );

  // ---------------- Persistent Comic Upload Queue ----------------

  const addComicFolders = useCallback(
    (
      fileList: FileList | File[] | null,
      fallbackTitle?: string,
      handleEntries?: Array<{ handle: FileSystemFileHandleLike; relativePath: string }>,
    ) => {
      if (!fileList) return;
      const incoming = Array.isArray(fileList) ? fileList : Array.from(fileList);
      if (incoming.length === 0) return;

      const defaultTitle =
        fallbackTitle?.trim() ||
        `Truyện mới ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`;
      const folders = groupComicFilesByFolder(incoming, defaultTitle);
      if (folders.length === 0) return;

      const handleByFile = new Map<File, { handle: FileSystemFileHandleLike; relativePath: string }>();
      if (handleEntries) {
        incoming.forEach((file, idx) => {
          const item = handleEntries[idx];
          if (item) handleByFile.set(file, item);
        });
      }

      commitComicEntries((prev) => {
        const next = [...prev];
        const existingKeys = new Set(
          next
            .filter((e) => e.status !== 'cancelled' && !e.needsRelink)
            .map((e) => `${e.folder.sourceFolder}::${e.totalPages}::${e.folder.totalBytes}`),
        );
        const existingManifestKeys = new Set(
          next
            .filter((e) => e.status !== 'cancelled' && !e.needsRelink && e.folder.files.length > 0)
            .map((e) => {
              const manifest = e.folder.files.map((f) => `${f.name.toLowerCase()}:${f.size || 0}`).join('|');
              return `${e.title.trim().toLowerCase()}::${manifest}`;
            }),
        );

        for (const folder of folders) {
          const folderHandles = folder.files
            .map((f) => handleByFile.get(f))
            .filter((h): h is { handle: FileSystemFileHandleLike; relativePath: string } => Boolean(h));

          const relinkIdx = next.findIndex(
            (e) =>
              e.needsRelink &&
              (e.folder.sourceFolder === folder.sourceFolder ||
                (e.title === folder.title && e.totalPages === folder.files.length)),
          );
          if (relinkIdx >= 0) {
            const target = next[relinkIdx];
            next[relinkIdx] = {
              ...target,
              folder,
              totalPages: folder.files.length,
              status: 'queued',
              needsRelink: false,
              needsPermission: false,
              errorMessage: undefined,
            };
            if (folderHandles.length > 0) {
              comicHandlesRef.current.set(target.localId, folderHandles);
            }
            void saveComicPayload(
              target.localId,
              folder.files,
              folderHandles.length > 0 ? folderHandles : undefined,
            );
            continue;
          }

          const sig = `${folder.sourceFolder}::${folder.files.length}::${folder.totalBytes}`;
          const manifestKey = `${folder.title.trim().toLowerCase()}::${folder.files.map((f) => `${f.name.toLowerCase()}:${f.size || 0}`).join('|')}`;
          if (existingKeys.has(sig) || existingManifestKeys.has(manifestKey)) continue;
          existingKeys.add(sig);
          existingManifestKeys.add(manifestKey);
          const localId = `comic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          if (folderHandles.length > 0) {
            comicHandlesRef.current.set(localId, folderHandles);
          }
          void saveComicPayload(
            localId,
            folder.files,
            folderHandles.length > 0 ? folderHandles : undefined,
          );
          next.push({
            localId,
            folder,
            title: folder.title,
            totalPages: folder.files.length,
            status: 'queued',
            uploadedPages: 0,
            uploadedBytes: 0,
          });
        }
        return next;
      });
      setUploadMode('comics');
    },
    [commitComicEntries],
  );

  const updateComicTitle = useCallback(
    (localId: string, title: string) => {
      commitComicEntries((prev) =>
        prev.map((item) => (item.localId === localId ? { ...item, title } : item)),
      );
    },
    [commitComicEntries],
  );

  const runComicQueue = useCallback(async () => {
    if (comicLoopRunningRef.current) return;
    comicLoopRunningRef.current = true;
    setComicUploading(true);

    try {
      while (true) {
        const target = comicEntriesRef.current.find(
          (e) =>
            e.status === 'queued' &&
            !e.needsPermission &&
            !e.needsRelink &&
            e.folder.files.length > 0,
        );
        if (!target) break;

        const { localId } = target;
        delete comicControlRef.current[localId];
        const itemAbort = new AbortController();
        comicAbortRef.current[localId] = itemAbort;

        commitComicEntries((prev) =>
          prev.map((e) =>
            e.localId === localId
              ? { ...e, status: 'uploading', errorMessage: undefined, retryAttempt: undefined }
              : e,
          ),
        );

        const isControlledStop = () =>
          comicControlRef.current[localId] === 'paused' ||
          comicControlRef.current[localId] === 'cancelled';

        try {
          const liveBeforeCreate = comicEntriesRef.current.find((e) => e.localId === localId);
          if (!liveBeforeCreate) continue;

          let comicId = liveBeforeCreate.comicId;
          if (!comicId) {
            const created = await retryWithBackoff(
              () =>
                api.createComic({
                  title: liveBeforeCreate.title.trim() || liveBeforeCreate.folder.title,
                  source_folder: liveBeforeCreate.folder.sourceFolder,
                  page_count: liveBeforeCreate.folder.files.length,
                  total_size_bytes: liveBeforeCreate.folder.totalBytes,
                  page_manifest: liveBeforeCreate.folder.files.map(
                    (f) => `${f.name.toLowerCase()}:${f.size || 0}`,
                  ),
                }),
              {
                ...effectiveRetryConfig,
                signal: itemAbort.signal,
                shouldAbort: isControlledStop,
                onRetry: (attempt) => {
                  commitComicEntries((prev) =>
                    prev.map((e) =>
                      e.localId === localId ? { ...e, retryAttempt: attempt } : e,
                    ),
                  );
                },
              },
            );
            comicId = created.id;
            commitComicEntries((prev) =>
              prev.map((e) =>
                e.localId === localId ? { ...e, comicId, retryAttempt: undefined } : e,
              ),
            );
          }

          let cursor = liveBeforeCreate.uploadedPages;
          let uploadedBytes = liveBeforeCreate.uploadedBytes;
          const files = liveBeforeCreate.folder.files;

          while (cursor < files.length) {
            const ctrl = comicControlRef.current[localId];
            if (ctrl === 'cancelled') {
              commitComicEntries((prev) =>
                prev.map((e) =>
                  e.localId === localId ? { ...e, status: 'cancelled', retryAttempt: undefined } : e,
                ),
              );
              break;
            }
            if (ctrl === 'paused') {
              commitComicEntries((prev) =>
                prev.map((e) =>
                  e.localId === localId ? { ...e, status: 'paused', retryAttempt: undefined } : e,
                ),
              );
              break;
            }

            const batch: Array<{ file: File; pageNumber: number }> = [];
            let batchBytes = 0;
            const maxFiles = Math.max(1, comicBatchMaxFilesRef.current || COMIC_BATCH_MAX_FILES);
            const maxBytes = Math.max(1024 * 1024, comicBatchMaxBytesRef.current || COMIC_BATCH_MAX_BYTES);
            while (cursor < files.length && batch.length < maxFiles) {
              const f = files[cursor];
              if (batch.length > 0 && batchBytes + (f.size || 0) > maxBytes) {
                break;
              }
              batch.push({ file: f, pageNumber: cursor + 1 });
              batchBytes += f.size || 0;
              cursor++;
            }

            const targetComicId = comicId!;
            await retryWithBackoff(
              () => api.uploadComicPages(targetComicId, batch),
              {
                ...effectiveRetryConfig,
                signal: itemAbort.signal,
                shouldAbort: isControlledStop,
                onRetry: (attempt) => {
                  commitComicEntries((prev) =>
                    prev.map((e) =>
                      e.localId === localId ? { ...e, retryAttempt: attempt } : e,
                    ),
                  );
                },
              },
            );
            uploadedBytes += batchBytes;
            const nextPages = cursor;
            const nextBytes = uploadedBytes;
            commitComicEntries((prev) =>
              prev.map((e) =>
                e.localId === localId
                  ? {
                      ...e,
                      uploadedPages: nextPages,
                      uploadedBytes: nextBytes,
                      retryAttempt: undefined,
                    }
                  : e,
              ),
            );
            if (cursor < files.length && (effectiveRetryConfig.baseDelayMs ?? 800) > 10) {
              await abortableDelay(80, itemAbort.signal);
            }
          }

          const finalCtrl = comicControlRef.current[localId];
          if (finalCtrl !== 'paused' && finalCtrl !== 'cancelled') {
            commitComicEntries((prev) =>
              prev.map((e) =>
                e.localId === localId
                  ? {
                      ...e,
                      status: 'completed',
                      uploadedPages: files.length,
                      uploadedBytes: liveBeforeCreate.folder.totalBytes,
                      retryAttempt: undefined,
                    }
                  : e,
              ),
            );
          }
        } catch (err) {
          const ctrlAfter = comicControlRef.current[localId];
          if (ctrlAfter === 'cancelled') {
            commitComicEntries((prev) =>
              prev.map((e) =>
                e.localId === localId ? { ...e, status: 'cancelled', retryAttempt: undefined } : e,
              ),
            );
          } else if (ctrlAfter === 'paused' || (err instanceof DOMException && err.name === 'AbortError')) {
            commitComicEntries((prev) =>
              prev.map((e) =>
                e.localId === localId ? { ...e, status: 'paused', retryAttempt: undefined } : e,
              ),
            );
          } else {
            const msg =
              err instanceof OfflineError
                ? err.message
                : err instanceof ApiError
                  ? err.message
                  : err instanceof Error
                    ? err.message
                    : 'Tải bộ truyện thất bại.';
            commitComicEntries((prev) =>
              prev.map((e) =>
                e.localId === localId
                  ? { ...e, status: 'error', errorMessage: msg, retryAttempt: undefined }
                  : e,
              ),
            );
          }
        } finally {
          delete comicAbortRef.current[localId];
        }
      }
    } finally {
      comicLoopRunningRef.current = false;
      setComicUploading(false);
    }
  }, [commitComicEntries, effectiveRetryConfig]);

  const startComicQueue = useCallback(() => {
    void runComicQueue();
  }, [runComicQueue]);

  const pauseComicEntry = useCallback(
    (localId: string) => {
      comicControlRef.current[localId] = 'paused';
      comicAbortRef.current[localId]?.abort();
      commitComicEntries((prev) =>
        prev.map((e) =>
          e.localId === localId && e.status === 'queued' ? { ...e, status: 'paused' } : e,
        ),
      );
    },
    [commitComicEntries],
  );

  const pauseComicEntries = useCallback(
    (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);
      for (const id of localIds) {
        comicControlRef.current[id] = 'paused';
        comicAbortRef.current[id]?.abort();
      }
      commitComicEntries((prev) =>
        prev.map((e) =>
          idSet.has(e.localId) && e.status === 'queued' ? { ...e, status: 'paused' } : e,
        ),
      );
    },
    [commitComicEntries],
  );

  const unlockPendingComicHandles = useCallback(
    async (targetIds: string[]): Promise<void> => {
      for (const localId of targetIds) {
        const entry = comicEntriesRef.current.find((e) => e.localId === localId);
        if (!entry || entry.folder.files.length > 0) continue;
        const handleEntries = comicHandlesRef.current.get(localId);
        if (!handleEntries || handleEntries.length === 0) continue;
        const perm = await readHandlePermission(handleEntries[0].handle, true);
        if (perm !== 'granted') continue;
        try {
          const files = await Promise.all(
            handleEntries.map(async (item) => {
              const f = await item.handle.getFile();
              try {
                Object.defineProperty(f, 'webkitRelativePath', {
                  value: item.relativePath,
                  configurable: true,
                });
              } catch {
                // ignore
              }
              return f;
            }),
          );
          commitComicEntries((prev) =>
            prev.map((c) =>
              c.localId === localId
                ? {
                    ...c,
                    folder: { ...c.folder, files },
                    totalPages: files.length,
                    needsPermission: false,
                    needsRelink: false,
                  }
                : c,
            ),
          );
        } catch {
          commitComicEntries((prev) =>
            prev.map((c) =>
              c.localId === localId
                ? { ...c, needsPermission: false, needsRelink: true }
                : c,
            ),
          );
        }
      }
    },
    [commitComicEntries],
  );

  const resumeComicEntry = useCallback(
    (localId: string) => {
      const target = comicEntriesRef.current.find((e) => e.localId === localId);
      if (!target || target.needsRelink) return;
      delete comicControlRef.current[localId];

      const finish = () => {
        const latest = comicEntriesRef.current.find((e) => e.localId === localId);
        if (!latest || latest.folder.files.length === 0) return;
        commitComicEntries((prev) =>
          prev.map((e) =>
            e.localId === localId ? { ...e, status: 'queued', errorMessage: undefined } : e,
          ),
        );
        void runComicQueue();
      };

      if (target.folder.files.length === 0 && target.needsPermission) {
        void unlockPendingComicHandles([localId]).then(finish);
        return;
      }
      finish();
    },
    [commitComicEntries, runComicQueue, unlockPendingComicHandles],
  );

  const resumeComicEntries = useCallback(
    (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);
      for (const id of localIds) {
        delete comicControlRef.current[id];
      }
      const needPermIds = comicEntriesRef.current
        .filter(
          (e) =>
            idSet.has(e.localId) &&
            (e.status === 'paused' || e.status === 'error') &&
            e.needsPermission &&
            e.folder.files.length === 0,
        )
        .map((e) => e.localId);

      const finish = () => {
        commitComicEntries((prev) =>
          prev.map((e) =>
            idSet.has(e.localId) &&
            e.folder.files.length > 0 &&
            (e.status === 'paused' || e.status === 'error')
              ? { ...e, status: 'queued', errorMessage: undefined }
              : e,
          ),
        );
        void runComicQueue();
      };

      if (needPermIds.length > 0) {
        void unlockPendingComicHandles(needPermIds).then(finish);
        return;
      }
      finish();
    },
    [commitComicEntries, runComicQueue, unlockPendingComicHandles],
  );

  const retryAllFailedComics = useCallback(() => {
    const failedNeedPermIds = comicEntriesRef.current
      .filter((e) => e.status === 'error' && e.needsPermission && e.folder.files.length === 0)
      .map((e) => e.localId);

    for (const e of comicEntriesRef.current) {
      if (e.status === 'error') {
        delete comicControlRef.current[e.localId];
      }
    }

    const finish = () => {
      commitComicEntries((prev) =>
        prev.map((e) =>
          e.status === 'error' && e.folder.files.length > 0
            ? { ...e, status: 'queued', errorMessage: undefined }
            : e,
        ),
      );
      void runComicQueue();
    };

    if (failedNeedPermIds.length > 0) {
      void unlockPendingComicHandles(failedNeedPermIds).then(finish);
      return;
    }
    finish();
  }, [commitComicEntries, runComicQueue, unlockPendingComicHandles]);

  const cancelOrRemoveComicEntry = useCallback(
    (localId: string) => {
      const entry = comicEntriesRef.current.find((e) => e.localId === localId);
      if (!entry) return;
      if (entry.status === 'uploading') {
        comicControlRef.current[localId] = 'cancelled';
        comicAbortRef.current[localId]?.abort();
      } else {
        commitComicEntries((prev) => prev.filter((e) => e.localId !== localId));
      }
    },
    [commitComicEntries],
  );

  const cancelOrRemoveComicEntries = useCallback(
    (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);
      for (const e of comicEntriesRef.current) {
        if (idSet.has(e.localId) && e.status === 'uploading') {
          comicControlRef.current[e.localId] = 'cancelled';
          comicAbortRef.current[e.localId]?.abort();
        }
      }
      commitComicEntries((prev) =>
        prev.filter((e) => !idSet.has(e.localId) || e.status === 'uploading'),
      );
    },
    [commitComicEntries],
  );

  const clearFinishedComics = useCallback(() => {
    commitComicEntries((prev) =>
      prev.filter((e) => e.status !== 'completed' && e.status !== 'cancelled'),
    );
  }, [commitComicEntries]);

  // Computed video counts
  const activeEntry = useMemo(
    () =>
      entries.find(
        (e) => e.snapshot.status === 'uploading' || e.snapshot.status === 'finalizing',
      ) || null,
    [entries],
  );

  const queuedCount = useMemo(
    () => entries.filter((e) => e.snapshot.status === 'queued').length,
    [entries],
  );

  const pendingTotalCount = useMemo(
    () =>
      entries.filter(
        (e) =>
          e.snapshot.status === 'queued' ||
          e.snapshot.status === 'uploading' ||
          e.snapshot.status === 'finalizing' ||
          e.snapshot.status === 'paused',
      ).length,
    [entries],
  );

  const completedCount = useMemo(
    () => entries.filter((e) => e.snapshot.status === 'completed').length,
    [entries],
  );

  const failedCount = useMemo(
    () => entries.filter((e) => e.snapshot.status === 'error').length,
    [entries],
  );

  const hasPausedBlocker = useMemo(
    () => entries.some((e) => e.snapshot.status === 'paused' && Boolean(e.snapshot.sessionId)),
    [entries],
  );

  // Computed comic counts
  const activeComicEntry = useMemo(
    () => comicEntries.find((e) => e.status === 'uploading') || null,
    [comicEntries],
  );

  const comicQueuedCount = useMemo(
    () => comicEntries.filter((e) => e.status === 'queued').length,
    [comicEntries],
  );

  const comicPendingCount = useMemo(
    () =>
      comicEntries.filter(
        (e) => e.status === 'queued' || e.status === 'uploading' || e.status === 'paused',
      ).length,
    [comicEntries],
  );

  const comicCompletedCount = useMemo(
    () => comicEntries.filter((e) => e.status === 'completed').length,
    [comicEntries],
  );

  const comicFailedCount = useMemo(
    () => comicEntries.filter((e) => e.status === 'error').length,
    [comicEntries],
  );

  const [imageEntries, setImageEntries] = useState<ImageUploadEntry[]>([]);
  const imageEntriesRef = useRef<ImageUploadEntry[]>([]);
  const imageRunningRef = useRef(false);

  const commitImageEntries = useCallback(
    (updater: (prev: ImageUploadEntry[]) => ImageUploadEntry[]) => {
      const next = updater(imageEntriesRef.current);
      imageEntriesRef.current = next;
      setImageEntries(next);
    },
    [],
  );

  const runImageQueue = useCallback(async () => {
    if (imageRunningRef.current) return;
    imageRunningRef.current = true;
    try {
      while (true) {
        const nextItem = imageEntriesRef.current.find((e) => e.status === 'queued');
        if (!nextItem) break;

        commitImageEntries((prev) =>
          prev.map((e) =>
            e.localId === nextItem.localId ? { ...e, status: 'uploading', errorMessage: undefined } : e,
          ),
        );

        try {
          const maxFiles = Math.max(1, comicBatchMaxFilesRef.current || 4);
          const maxBytes = Math.max(1024 * 1024, comicBatchMaxBytesRef.current || 16 * 1024 * 1024);
          let cursor = 0;
          while (cursor < nextItem.files.length) {
            const batchFiles: File[] = [];
            const batchTitles: string[] = [];
            let batchBytes = 0;
            while (cursor < nextItem.files.length && batchFiles.length < maxFiles) {
              const f = nextItem.files[cursor];
              if (batchFiles.length > 0 && batchBytes + (f.size || 0) > maxBytes) break;
              batchFiles.push(f);
              batchTitles.push(nextItem.titles[cursor] || f.name.replace(/\.[^.]+$/, ''));
              batchBytes += f.size || 0;
              cursor++;
            }
            await retryWithBackoff(() => api.uploadImages(batchFiles, batchTitles), effectiveRetryConfig);
            const uploadedSoFar = cursor;
            commitImageEntries((prev) =>
              prev.map((e) =>
                e.localId === nextItem.localId ? { ...e, uploadedFiles: uploadedSoFar } : e,
              ),
            );
          }

          commitImageEntries((prev) =>
            prev.map((e) =>
              e.localId === nextItem.localId
                ? { ...e, status: 'completed', uploadedFiles: e.totalFiles }
                : e,
            ),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Lỗi tải ảnh lên máy chủ';
          commitImageEntries((prev) =>
            prev.map((e) =>
              e.localId === nextItem.localId ? { ...e, status: 'error', errorMessage: msg } : e,
            ),
          );
        }
      }
    } finally {
      imageRunningRef.current = false;
    }
  }, [commitImageEntries, effectiveRetryConfig]);

  const enqueueImages = useCallback(
    (files: File[], opts?: { autoStart?: boolean; titles?: string[] }) => {
      if (!files.length) return;
      const localId = `imgbatch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const entry: ImageUploadEntry = {
        localId,
        files,
        titles: opts?.titles ?? files.map((f) => f.name.replace(/\.[^.]+$/, '')),
        totalFiles: files.length,
        uploadedFiles: 0,
        totalBytes: files.reduce((s, f) => s + (f.size || 0), 0),
        status: 'queued',
      };
      commitImageEntries((prev) => [...prev, entry]);
      if (opts?.autoStart !== false) {
        void runImageQueue();
      }
    },
    [commitImageEntries, runImageQueue],
  );

  const clearFinishedImages = useCallback(() => {
    commitImageEntries((prev) => prev.filter((e) => e.status !== 'completed'));
  }, [commitImageEntries]);

  const imageUploading = useMemo(
    () => imageEntries.some((e) => e.status === 'uploading'),
    [imageEntries],
  );
  const imagePendingCount = useMemo(
    () => imageEntries.filter((e) => e.status === 'queued' || e.status === 'uploading').length,
    [imageEntries],
  );

  const totalPendingCount = pendingTotalCount + comicPendingCount + imagePendingCount;

  // Hydrate persisted video and comic file payloads from IndexedDB after reload and continue queues automatically.
  useEffect(() => {
    const initialVideos = initialSessionRef.current.videos;
    const initialComics = initialSessionRef.current.comics;
    if (initialVideos.length === 0 && initialComics.length === 0) return;

    let cancelled = false;

    const hydrate = async () => {
      let shouldPumpVideos = false;
      for (const persisted of initialVideos) {
        if (cancelled) return;
        const restored = await restoreVideoPayload(persisted.localId);
        if (cancelled) return;

        if (restored?.file) {
          if (restored.handle) {
            videoHandlesRef.current.set(persisted.localId, restored.handle);
          }
          buildUploader(
            persisted.localId,
            restored.file,
            persisted.title,
            persisted.sessionId,
            persisted.offset,
          );
          const autoQueue =
            autoRunVideoIdsRef.current.has(persisted.localId) && persisted.status !== 'error';
          if (autoQueue) shouldPumpVideos = true;
          commitEntries((prev) =>
            prev.map((entry) =>
              entry.localId === persisted.localId
                ? {
                    ...entry,
                    file: restored.file,
                    needsPermission: false,
                    needsRelink: false,
                    snapshot: {
                      ...entry.snapshot,
                      status: autoQueue ? 'queued' : entry.snapshot.status,
                    },
                  }
                : entry,
            ),
          );
        } else if (restored?.handle && restored.needsPermission) {
          videoHandlesRef.current.set(persisted.localId, restored.handle);
          commitEntries((prev) =>
            prev.map((entry) =>
              entry.localId === persisted.localId
                ? { ...entry, needsPermission: true, needsRelink: false }
                : entry,
            ),
          );
        } else {
          commitEntries((prev) =>
            prev.map((entry) =>
              entry.localId === persisted.localId
                ? { ...entry, needsPermission: false, needsRelink: true }
                : entry,
            ),
          );
        }
      }

      if (shouldPumpVideos && !cancelled) {
        pumpRef.current();
      }

      let shouldRunComics = false;
      for (const persisted of initialComics) {
        if (cancelled) return;
        const restored = await restoreComicPayload(persisted.localId);
        if (cancelled) return;

        if (restored?.files && restored.files.length > 0) {
          if (restored.handles) {
            comicHandlesRef.current.set(persisted.localId, restored.handles);
          }
          const autoQueue =
            autoRunComicIdsRef.current.has(persisted.localId) && persisted.status !== 'error';
          if (autoQueue) shouldRunComics = true;
          commitComicEntries((prev) =>
            prev.map((entry) =>
              entry.localId === persisted.localId
                ? {
                    ...entry,
                    folder: { ...entry.folder, files: restored.files! },
                    totalPages: restored.files!.length,
                    needsPermission: false,
                    needsRelink: false,
                    status: autoQueue ? 'queued' : entry.status,
                  }
                : entry,
            ),
          );
        } else if (restored?.handles && restored.needsPermission) {
          comicHandlesRef.current.set(persisted.localId, restored.handles);
          commitComicEntries((prev) =>
            prev.map((entry) =>
              entry.localId === persisted.localId
                ? { ...entry, needsPermission: true, needsRelink: false }
                : entry,
            ),
          );
        } else {
          commitComicEntries((prev) =>
            prev.map((entry) =>
              entry.localId === persisted.localId
                ? { ...entry, needsPermission: false, needsRelink: true }
                : entry,
            ),
          );
        }
      }

      if (shouldRunComics && !cancelled) {
        void runComicQueue();
      }
    };

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [buildUploader, commitComicEntries, commitEntries, runComicQueue]);

  const value = useMemo<UploadQueueContextValue>(
    () => ({
      uploadMode,
      setUploadMode,
      entries,
      orphanedSessions,
      activeEntry,
      queuedCount,
      pendingTotalCount,
      completedCount,
      failedCount,
      hasPausedBlocker,
      addFiles,
      pauseEntry,
      pauseEntries,
      resumeOrRetryEntry,
      resumeEntries,
      retryAllFailed,
      cancelEntry,
      cancelEntries,
      clearFinished,
      refreshOrphanedSessions,
      cancelOrphanedSession,
      comicEntries,
      activeComicEntry,
      comicUploading,
      comicPendingCount,
      comicQueuedCount,
      comicCompletedCount,
      comicFailedCount,
      totalPendingCount,
      addComicFolders,
      updateComicTitle,
      startComicQueue,
      pauseComicEntry,
      pauseComicEntries,
      resumeComicEntry,
      resumeComicEntries,
      retryAllFailedComics,
      cancelOrRemoveComicEntry,
      cancelOrRemoveComicEntries,
      clearFinishedComics,
      imageEntries,
      imageUploading,
      imagePendingCount,
      enqueueImages,
      clearFinishedImages,
    }),
    [
      uploadMode,
      entries,
      orphanedSessions,
      activeEntry,
      queuedCount,
      pendingTotalCount,
      completedCount,
      failedCount,
      hasPausedBlocker,
      addFiles,
      pauseEntry,
      pauseEntries,
      resumeOrRetryEntry,
      resumeEntries,
      retryAllFailed,
      cancelEntry,
      cancelEntries,
      clearFinished,
      refreshOrphanedSessions,
      cancelOrphanedSession,
      comicEntries,
      activeComicEntry,
      comicUploading,
      comicPendingCount,
      comicQueuedCount,
      comicCompletedCount,
      comicFailedCount,
      totalPendingCount,
      addComicFolders,
      updateComicTitle,
      startComicQueue,
      pauseComicEntry,
      pauseComicEntries,
      resumeComicEntry,
      resumeComicEntries,
      retryAllFailedComics,
      cancelOrRemoveComicEntry,
      cancelOrRemoveComicEntries,
      clearFinishedComics,
      imageEntries,
      imageUploading,
      imagePendingCount,
      enqueueImages,
      clearFinishedImages,
    ],
  );

  return <UploadQueueContext.Provider value={value}>{children}</UploadQueueContext.Provider>;
}

export function useUploadQueue(): UploadQueueContextValue {
  const ctx = useContext(UploadQueueContext);
  return ctx ?? NOOP_QUEUE_VALUE;
}
