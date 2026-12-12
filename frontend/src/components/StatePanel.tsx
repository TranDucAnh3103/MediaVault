import { Button } from '@mui/material';
import { AlertCircle, FolderSearch, Loader2, RefreshCw, WifiOff } from 'lucide-react';

interface StatePanelProps {
  kind: 'loading' | 'empty' | 'error' | 'offline';
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}

export function StatePanel({ kind, title, message, onRetry, retryLabel = 'Thử lại' }: StatePanelProps) {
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
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '12px' }}>
        <Icon
          size={22}
          aria-hidden="true"
          style={{
            color:
              kind === 'error'
                ? 'var(--danger)'
                : kind === 'offline'
                  ? 'var(--warning)'
                  : 'var(--text-secondary)',
            flexShrink: 0,
          }}
        />
        <h2 style={{ margin: 0, fontSize: '1.08rem', color: 'var(--text-primary)' }}>{title}</h2>
      </div>
      <p style={{ margin: 0, color: 'var(--text-secondary)' }}>{message}</p>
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
    </section>
  );
}
