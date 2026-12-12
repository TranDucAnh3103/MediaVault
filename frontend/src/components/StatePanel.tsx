import type { ReactNode } from 'react';
import { Button } from '@mui/material';
import { AlertCircle, FolderSearch, Loader2, RefreshCw, WifiOff } from 'lucide-react';

interface StatePanelProps {
  kind: 'loading' | 'empty' | 'error' | 'offline';
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  action?: ReactNode;
}

export function StatePanel({ kind, title, message, onRetry, retryLabel = 'Thử lại', action }: StatePanelProps) {
  const Icon =
    kind === 'offline'
      ? WifiOff
      : kind === 'error'
        ? AlertCircle
        : kind === 'loading'
          ? Loader2
          : FolderSearch;

  return (
    <section
      className={`state-panel ${kind === 'error' ? 'error' : ''}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live="polite"
    >
      <div className="state-panel-icon" aria-hidden="true">
        <Icon
          size={22}
          style={{
            color:
              kind === 'error'
                ? 'var(--danger)'
                : kind === 'offline'
                  ? 'var(--warning)'
                  : 'var(--text-secondary)',
          }}
        />
      </div>
      <h2 className="state-panel-title">{title}</h2>
      <p className="state-panel-message">{message}</p>
      {(onRetry || action) && (
        <div className="state-panel-actions">
          {onRetry && (
            <Button
              type="button"
              size="small"
              variant="contained"
              color="primary"
              onClick={onRetry}
              startIcon={<RefreshCw size={15} aria-hidden="true" />}
            >
              {retryLabel}
            </Button>
          )}
          {action}
        </div>
      )}
    </section>
  );
}
