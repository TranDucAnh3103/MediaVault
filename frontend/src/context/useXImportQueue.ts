import { useCallback, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';

type ImportResult = Awaited<ReturnType<typeof api.importXCatalogJSON>>;
type XImportInput = File | string;

interface XImportEntry {
  id: number;
  name: string;
  input?: XImportInput;
  status: 'queued' | 'running' | 'completed' | 'error';
  result?: ImportResult;
  error?: string;
}

export interface XImportQueue {
  entries: XImportEntry[];
  revision: number;
  enqueue: (inputs: XImportInput[]) => void;
  retry: (id: number) => void;
  remove: (id: number) => void;
}

export function useXImportQueue(): XImportQueue {
  const [entries, setEntries] = useState<XImportEntry[]>([]);
  const [revision, setRevision] = useState(0);
  const entriesRef = useRef<XImportEntry[]>([]);
  const running = useRef(false);
  const nextId = useRef(0);

  const commit = useCallback((update: (current: XImportEntry[]) => XImportEntry[]) => {
    entriesRef.current = update(entriesRef.current);
    setEntries(entriesRef.current);
  }, []);

  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      let entry = entriesRef.current.find((item) => item.status === 'queued');
      while (entry?.input !== undefined) {
        const { id, input } = entry;
        commit((items) => items.map((item) => item.id === id ? { ...item, status: 'running' } : item));
        try {
          const raw = (typeof input === 'string' ? input : await input.text()).trim();
          if (!raw) throw new Error('Nội dung JSON trống.');
          const result = await api.importXCatalogJSON(raw);
          commit((items) => items.map((item) => item.id === id
            ? { ...item, input: undefined, status: 'completed', result }
            : item));
          setRevision((value) => value + 1);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Không thể nhập JSON từ X.';
          commit((items) => items.map((item) => item.id === id
            ? { ...item, status: 'error', error: message }
            : item));
        }
        entry = entriesRef.current.find((item) => item.status === 'queued');
      }
    } finally {
      running.current = false;
    }
  }, [commit]);

  const enqueue = useCallback((inputs: XImportInput[]) => {
    const added = inputs.map((input): XImportEntry => ({
      id: ++nextId.current,
      name: typeof input === 'string' ? 'JSON đã dán' : input.name,
      input,
      status: 'queued',
    }));
    if (added.length === 0) return;
    commit((items) => [...items, ...added]);
    void drain();
  }, [commit, drain]);

  const retry = useCallback((id: number) => {
    const entry = entriesRef.current.find((item) => item.id === id && item.status === 'error');
    if (!entry) return;
    commit((items) => [...items.filter((item) => item.id !== id), { ...entry, status: 'queued', error: undefined }]);
    void drain();
  }, [commit, drain]);

  const remove = useCallback((id: number) => {
    commit((items) => items.filter((item) => item.id !== id || item.status === 'running'));
  }, [commit]);

  return useMemo(() => ({ entries, revision, enqueue, retry, remove }), [entries, revision, enqueue, retry, remove]);
}
