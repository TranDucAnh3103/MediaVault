import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, OfflineError, api } from '../api/client';
import type { UploadSession } from '../api/types';
import { ResumableUploader, type UploadProgressSnapshot } from '../api/uploader';
import { groupComicFilesByFolder, type ParsedComicFolder } from '../utils/comicFolderParser';

export type UploadMode = 'drive' | 'local' | 'comics';

export interface UploadQueueEntry {
  localId: string;
  file: File;
  title: string;
  snapshot: UploadProgressSnapshot;
}

export type ComicEntryStatus = 'queued' | 'uploading' | 'paused' | 'completed' | 'error' | 'cancelled';

export interface ComicUploadEntry {
  localId: string;
  folder: ParsedComicFolder;
  title: string;
  status: ComicEntryStatus;
  comicId?: string;
  uploadedPages: number;
  uploadedBytes: number;
  errorMessage?: string;
}

const COMIC_BATCH_MAX_FILES = 6;
const COMIC_BATCH_MAX_BYTES = 6 * 1024 * 1024;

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
  addFiles: (fileList: FileList | File[] | null) => void;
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
  addComicFolders: (fileList: FileList | File[] | null, fallbackTitle?: string) => void;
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
};

export function UploadQueueProvider({ children }: { children: React.ReactNode }) {
  const [uploadMode, setUploadMode] = useState<UploadMode>('drive');
  const [entries, setEntries] = useState<UploadQueueEntry[]>([]);
  const [orphanedSessions, setOrphanedSessions] = useState<UploadSession[]>([]);

  const entriesRef = useRef<UploadQueueEntry[]>([]);
  const uploadersRef = useRef<Map<string, ResumableUploader>>(new Map());
  const activeLocalIdRef = useRef<string | null>(null);
  const pumpRef = useRef<() => void>(() => {});

  const [comicEntries, setComicEntries] = useState<ComicUploadEntry[]>([]);
  const [comicUploading, setComicUploading] = useState(false);
  const comicEntriesRef = useRef<ComicUploadEntry[]>([]);
  const comicLoopRunningRef = useRef(false);
  const comicControlRef = useRef<Record<string, 'paused' | 'cancelled'>>({});

  // Synchronous ref updates so background loops remain consistent even when UploadPage is unmounted.
  const commitEntries = useCallback(
    (updater: (prev: UploadQueueEntry[]) => UploadQueueEntry[]) => {
      const next = updater(entriesRef.current);
      entriesRef.current = next;
      setEntries(next);
    },
    [],
  );

  const commitComicEntries = useCallback(
    (updater: (prev: ComicUploadEntry[]) => ComicUploadEntry[]) => {
      const next = updater(comicEntriesRef.current);
      comicEntriesRef.current = next;
      setComicEntries(next);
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

  const addFiles = useCallback(
    (fileList: FileList | File[] | null) => {
      if (!fileList) return;
      const incoming = Array.isArray(fileList) ? fileList : Array.from(fileList);
      if (incoming.length === 0) return;

      const addedEntries: UploadQueueEntry[] = incoming.map((file) => {
        const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const title = file.name.replace(/\.[^/.]+$/, '') || file.name;

        const uploader = new ResumableUploader(file, title, (snap) => {
          commitEntries((prev) =>
            prev.map((entry) =>
              entry.localId === localId ? { ...entry, snapshot: snap } : entry,
            ),
          );
        });
        uploadersRef.current.set(localId, uploader);

        return {
          localId,
          file,
          title,
          snapshot: {
            offset: 0,
            expectedSize: file.size,
            status: 'queued',
          },
        };
      });

      setUploadMode('local');
      commitEntries((prev) => [...prev, ...addedEntries]);
      pumpQueue();
    },
    [commitEntries, pumpQueue],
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
    },
    [commitEntries, pumpQueue],
  );

  const retryAllFailed = useCallback(() => {
    commitEntries((prev) =>
      prev.map((entry) =>
        entry.snapshot.status === 'error'
          ? {
              ...entry,
              snapshot: { ...entry.snapshot, status: 'queued', errorMessage: undefined },
            }
          : entry,
      ),
    );
    pumpQueue();
  }, [commitEntries, pumpQueue]);

  const resumeEntries = useCallback(
    (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);
      commitEntries((prev) =>
        prev.map((entry) =>
          idSet.has(entry.localId) &&
          (entry.snapshot.status === 'paused' || entry.snapshot.status === 'error')
            ? {
                ...entry,
                snapshot: { ...entry.snapshot, status: 'queued', errorMessage: undefined },
              }
            : entry,
        ),
      );
      pumpQueue();
    },
    [commitEntries, pumpQueue],
  );

  const cancelEntry = useCallback(
    async (localId: string) => {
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

      // Synchronously mark all non-uploader entries as cancelled first so pumpQueue will not start them
      commitEntries((prev) =>
        prev.map((entry) => {
          if (!idSet.has(entry.localId)) return entry;
          if (entry.snapshot.status === 'completed' || entry.snapshot.status === 'cancelled') return entry;
          if (!uploadersRef.current.has(entry.localId)) {
            return { ...entry, snapshot: { ...entry.snapshot, status: 'cancelled' } };
          }
          return entry;
        }),
      );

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
      } else {
        remaining.push(entry);
      }
    }
    entriesRef.current = remaining;
    setEntries(remaining);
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
    (fileList: FileList | File[] | null, fallbackTitle?: string) => {
      if (!fileList) return;
      const incoming = Array.isArray(fileList) ? fileList : Array.from(fileList);
      if (incoming.length === 0) return;

      const defaultTitle =
        fallbackTitle?.trim() ||
        `Truyện mới ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`;
      const folders = groupComicFilesByFolder(incoming, defaultTitle);
      if (folders.length === 0) return;

      commitComicEntries((prev) => {
        const next = [...prev];
        const existingKeys = new Set(
          next
            .filter((e) => e.status !== 'cancelled')
            .map((e) => `${e.folder.sourceFolder}::${e.folder.files.length}::${e.folder.totalBytes}`),
        );
        for (const folder of folders) {
          const sig = `${folder.sourceFolder}::${folder.files.length}::${folder.totalBytes}`;
          if (existingKeys.has(sig)) continue;
          existingKeys.add(sig);
          next.push({
            localId: `comic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            folder,
            title: folder.title,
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
        const target = comicEntriesRef.current.find((e) => e.status === 'queued');
        if (!target) break;

        const { localId } = target;
        delete comicControlRef.current[localId];
        commitComicEntries((prev) =>
          prev.map((e) =>
            e.localId === localId ? { ...e, status: 'uploading', errorMessage: undefined } : e,
          ),
        );

        try {
          const liveBeforeCreate = comicEntriesRef.current.find((e) => e.localId === localId);
          if (!liveBeforeCreate) continue;

          let comicId = liveBeforeCreate.comicId;
          if (!comicId) {
            const created = await api.createComic({
              title: liveBeforeCreate.title.trim() || liveBeforeCreate.folder.title,
              source_folder: liveBeforeCreate.folder.sourceFolder,
            });
            comicId = created.id;
            commitComicEntries((prev) =>
              prev.map((e) => (e.localId === localId ? { ...e, comicId } : e)),
            );
          }

          let cursor = liveBeforeCreate.uploadedPages;
          let uploadedBytes = liveBeforeCreate.uploadedBytes;
          const files = liveBeforeCreate.folder.files;

          while (cursor < files.length) {
            const ctrl = comicControlRef.current[localId];
            if (ctrl === 'cancelled') {
              commitComicEntries((prev) =>
                prev.map((e) => (e.localId === localId ? { ...e, status: 'cancelled' } : e)),
              );
              break;
            }
            if (ctrl === 'paused') {
              commitComicEntries((prev) =>
                prev.map((e) => (e.localId === localId ? { ...e, status: 'paused' } : e)),
              );
              break;
            }

            const batch: Array<{ file: File; pageNumber: number }> = [];
            let batchBytes = 0;
            while (cursor < files.length && batch.length < COMIC_BATCH_MAX_FILES) {
              const f = files[cursor];
              if (batch.length > 0 && batchBytes + (f.size || 0) > COMIC_BATCH_MAX_BYTES) {
                break;
              }
              batch.push({ file: f, pageNumber: cursor + 1 });
              batchBytes += f.size || 0;
              cursor++;
            }

            await api.uploadComicPages(comicId, batch);
            uploadedBytes += batchBytes;
            const nextPages = cursor;
            const nextBytes = uploadedBytes;
            commitComicEntries((prev) =>
              prev.map((e) =>
                e.localId === localId
                  ? { ...e, uploadedPages: nextPages, uploadedBytes: nextBytes }
                  : e,
              ),
            );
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
                    }
                  : e,
              ),
            );
          }
        } catch (err) {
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
              e.localId === localId ? { ...e, status: 'error', errorMessage: msg } : e,
            ),
          );
        }
      }
    } finally {
      comicLoopRunningRef.current = false;
      setComicUploading(false);
    }
  }, [commitComicEntries]);

  const startComicQueue = useCallback(() => {
    void runComicQueue();
  }, [runComicQueue]);

  const pauseComicEntry = useCallback(
    (localId: string) => {
      comicControlRef.current[localId] = 'paused';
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
      }
      commitComicEntries((prev) =>
        prev.map((e) =>
          idSet.has(e.localId) && e.status === 'queued' ? { ...e, status: 'paused' } : e,
        ),
      );
    },
    [commitComicEntries],
  );

  const resumeComicEntry = useCallback(
    (localId: string) => {
      delete comicControlRef.current[localId];
      commitComicEntries((prev) =>
        prev.map((e) =>
          e.localId === localId ? { ...e, status: 'queued', errorMessage: undefined } : e,
        ),
      );
      void runComicQueue();
    },
    [commitComicEntries, runComicQueue],
  );

  const resumeComicEntries = useCallback(
    (localIds: string[]) => {
      if (localIds.length === 0) return;
      const idSet = new Set(localIds);
      for (const id of localIds) {
        delete comicControlRef.current[id];
      }
      commitComicEntries((prev) =>
        prev.map((e) =>
          idSet.has(e.localId) && (e.status === 'paused' || e.status === 'error')
            ? { ...e, status: 'queued', errorMessage: undefined }
            : e,
        ),
      );
      void runComicQueue();
    },
    [commitComicEntries, runComicQueue],
  );

  const retryAllFailedComics = useCallback(() => {
    commitComicEntries((prev) =>
      prev.map((e) =>
        e.status === 'error' ? { ...e, status: 'queued', errorMessage: undefined } : e,
      ),
    );
    void runComicQueue();
  }, [commitComicEntries, runComicQueue]);

  const cancelOrRemoveComicEntry = useCallback(
    (localId: string) => {
      const entry = comicEntriesRef.current.find((e) => e.localId === localId);
      if (!entry) return;
      if (entry.status === 'uploading') {
        comicControlRef.current[localId] = 'cancelled';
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

  const totalPendingCount = pendingTotalCount + comicPendingCount;

  // Warn only on full page unload/reload while an active upload exists in memory
  useEffect(() => {
    const hasRunningVideo = entries.some(
      (e) =>
        e.snapshot.status === 'queued' ||
        e.snapshot.status === 'uploading' ||
        e.snapshot.status === 'finalizing',
    );
    const hasRunningComic = comicEntries.some((e) => e.status === 'uploading');
    if (!hasRunningVideo && !hasRunningComic) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [entries, comicEntries]);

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
    ],
  );

  return <UploadQueueContext.Provider value={value}>{children}</UploadQueueContext.Provider>;
}

export function useUploadQueue(): UploadQueueContextValue {
  const ctx = useContext(UploadQueueContext);
  return ctx ?? NOOP_QUEUE_VALUE;
}
