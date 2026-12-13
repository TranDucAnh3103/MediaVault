import { useEffect, useState } from 'react';
import type { RollbackContentKind } from '../utils/listRollback';

/**
 * Scrolls the rolled-back item card into view once the paginated list finishes
 * loading and applies a temporary focus ring highlight.
 */
export function useListFocusRollback<T extends { id: string }>(
  kind: RollbackContentKind,
  items: T[],
  loading: boolean,
  focusId: string,
  onClearFocus?: () => void,
): string {
  const [highlightedId, setHighlightedId] = useState('');

  useEffect(() => {
    if (loading || !focusId) return;
    const match = items.some((item) => item.id === focusId);
    if (!match) return;

    setHighlightedId(focusId);

    const frame = requestAnimationFrame(() => {
      const selector = `[data-rollback-kind="${kind}"][data-rollback-id="${CSS.escape(focusId)}"], [data-media-id="${CSS.escape(focusId)}"]`;
      const el = document.querySelector<HTMLElement>(selector);
      if (el) {
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        }
        const focusTarget = el.querySelector<HTMLElement>('a, button') ?? el;
        if (typeof focusTarget.focus === 'function') {
          try {
            focusTarget.focus({ preventScroll: true });
          } catch {
            // Ignore focus failures in headless test DOMs
          }
        }
      }
    });

    const clearTimer = window.setTimeout(() => {
      setHighlightedId('');
      onClearFocus?.();
    }, 2800);

    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(clearTimer);
    };
  }, [focusId, items, kind, loading, onClearFocus]);

  return highlightedId;
}
