import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import type { UploadSession } from '../api/types';
import { ResumableUploader, type UploadProgressSnapshot } from '../api/uploader';

export type UploadMode = 'drive' | 'local';

export interface UploadQueueEntry {
  localId: string;
  file: File;
  title: string;
  snapshot: UploadProgressSnapshot;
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
  addFiles: (fileList: FileList | File[] | null) => void;
  pauseEntry: (localId: string) => void;
  resumeOrRetryEntry: (localId: string) => void;
  retryAllFailed: () => void;
  cancelEntry: (localId: string) => Promise<void>;
  clearFinished: () => void;
  refreshOrphanedSessions: () => Promise<void>;
  cancelOrphanedSession: (sessionId: string) => Promise<void>;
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
  resumeOrRetryEntry: () => {},
  retryAllFailed: () => {},
  cancelEntry: async () => {},
  clearFinished: () => {},
  refreshOrphanedSessions: async () => {},
  cancelOrphanedSession: async () => {},
};

export function UploadQueueProvider({ children }: { children: React.ReactNode }) {
  const [uploadMode, setUploadMode] = useState<UploadMode>('drive');
  const [entries, setEntries] = useState<UploadQueueEntry[]>([]);
  const [orphanedSessions, setOrphanedSessions] = useState<UploadSession[]>([]);

  const entriesRef = useRef<UploadQueueEntry[]>([]);
  const uploadersRef = useRef<Map<string, ResumableUploader>>(new Map());
  const activeLocalIdRef = useRef<string | null>(null);
  const pumpRef = useRef<() => void>(() => {});

  const commitEntries = useCallback(
    (updater: (prev: UploadQueueEntry[]) => UploadQueueEntry[]) => {
      const next = updater(entriesRef.current);
      entriesRef.current = next;
      setEntries(next);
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

    // Because server enforces sequential UploadMaxConcurrent=1, a paused session with an active server ID
    // holds that slot until resumed or cancelled.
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

  const cancelEntry = useCallback(
    async (localId: string) => {
      const uploader = uploadersRef.current.get(localId);
      if (uploader) {
        try {
          await uploader.cancel();
        } catch {
          // Even if server cancel request failed, release local slot & allow retry/next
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
      entries.filter((e) =>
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

  // Warn only on full page unload/reload while an active or queued upload exists in memory
  useEffect(() => {
    const hasRunning = entries.some(
      (e) =>
        e.snapshot.status === 'queued' ||
        e.snapshot.status === 'uploading' ||
        e.snapshot.status === 'finalizing',
    );
    if (!hasRunning) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [entries]);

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
      resumeOrRetryEntry,
      retryAllFailed,
      cancelEntry,
      clearFinished,
      refreshOrphanedSessions,
      cancelOrphanedSession,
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
      resumeOrRetryEntry,
      retryAllFailed,
      cancelEntry,
      clearFinished,
      refreshOrphanedSessions,
      cancelOrphanedSession,
    ],
  );

  return <UploadQueueContext.Provider value={value}>{children}</UploadQueueContext.Provider>;
}

export function useUploadQueue(): UploadQueueContextValue {
  const ctx = useContext(UploadQueueContext);
  return ctx ?? NOOP_QUEUE_VALUE;
}
