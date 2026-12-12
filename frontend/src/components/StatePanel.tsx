import { Button, Paper } from '@mui/material';
import { AlertCircle, FolderSearch, RefreshCw, WifiOff } from 'lucide-react';

interface StatePanelProps {
  kind: 'loading' | 'empty' | 'error' | 'offline';
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}

export function StatePanel({ kind, title, message, onRetry, retryLabel = 'Thử lại' }: StatePanelProps) {
  const Icon = kind === 'offline' ? WifiOff : kind === 'error' ? AlertCircle : FolderSearch;
  const chipClass = kind === 'error' || kind === 'offline' ? 'chip chip--pink' : 'chip';

  return (
    <Paper
      component="section"
      className={`state-panel ${kind === 'error' ? 'error' : ''}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live="polite"
    >
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '14px' }}>
        <span className={chipClass} aria-hidden="true">
          <Icon size={20} />
        </span>
        <h2 style={{ margin: 0, fontSize: '1.1rem' }}>{title}</h2>
      </div>
      <p style={{ margin: 0, color: 'var(--neu-text)' }}>{message}</p>
      {onRetry && (
        <Button
          type="button"
          onClick={onRetry}
          startIcon={<RefreshCw size={16} aria-hidden="true" />}
        >
          {retryLabel}
        </Button>
      )}
    </Paper>
  );
}
