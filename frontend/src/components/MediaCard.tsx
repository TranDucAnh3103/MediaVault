import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { Card, Checkbox, LinearProgress } from '@mui/material';
import { AlertTriangle, CheckCircle2, Clock, Film, Star } from 'lucide-react';
import { resolveApiUrl } from '../api/client';
import type { MediaItem } from '../api/types';
import { SPRING_PRESS } from '../theme/motionTokens';
import { formatBytes, formatDuration } from '../utils/format';
import type { WatchNavState } from '../utils/libraryNav';

interface MediaCardProps {
  item: MediaItem;
  priority?: boolean;
  progressMs?: number;
  compact?: boolean;
  selectable?: boolean;
  selected?: boolean;
  highlighted?: boolean;
  linkState?: WatchNavState;
  onToggleSelect?: (id: string) => void;
}

export function MediaCard({
  item,
  priority = false,
  progressMs,
  compact = false,
  selectable = false,
  selected = false,
  highlighted = false,
  linkState,
  onToggleSelect,
}: MediaCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const resolvedPoster = item.poster_url ? resolveApiUrl(item.poster_url) : '';
  const showImage = item.thumbnail_status === 'ready' && Boolean(resolvedPoster) && !imgFailed;
  const posterW = item.thumbnail_width && item.thumbnail_width > 0 ? item.thumbnail_width : 640;
  const posterH = item.thumbnail_height && item.thumbnail_height > 0 ? item.thumbnail_height : 360;

  const statusMeta = resolveStatusDisplay(item.media_status, item.thumbnail_status);
  const StatusIcon = statusMeta.icon;

  const progressPct =
    typeof progressMs === 'number' && item.duration_ms > 0
      ? Math.min(100, Math.round((progressMs / item.duration_ms) * 100))
      : null;

  return (
    <motion.div
      whileTap={{ scale: 0.985 }}
      transition={SPRING_PRESS}
      style={{ display: 'flex', flexDirection: 'column', height: '100%' }}
    >
      <Card
        component="article"
        data-media-id={item.id}
        className={`media-card ${compact ? 'media-card--list' : ''} ${highlighted ? 'media-card--focused' : ''}`}
        style={{
          height: '100%',
          outline: selected && !highlighted ? '2px solid var(--neu-accent)' : undefined,
        }}
      >
        {selectable && onToggleSelect && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: compact ? 0 : '8px' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600, color: 'var(--neu-heading)' }}>
              <Checkbox
                size="small"
                checked={selected}
                onChange={() => onToggleSelect(item.id)}
                slotProps={{ input: { 'aria-label': `Chọn ${item.title}` } }}
              />
              <span>Chọn</span>
            </label>
            <span className="tabular" style={{ fontSize: '0.78rem', color: 'var(--neu-muted)' }}>
              {formatBytes(item.size_bytes)}
            </span>
          </div>
        )}
        <Link to={`/watch/${item.id}`} state={linkState} className="media-card-link" aria-label={`Mở ${item.title}`}>
          <div className="poster-frame">
            {showImage ? (
              <img
                className="poster-img"
                src={resolvedPoster}
                alt={`Ảnh bìa ${item.title}`}
                width={posterW}
                height={posterH}
                loading={priority ? undefined : 'lazy'}
                decoding="async"
                onError={() => setImgFailed(true)}
              />
            ) : (
              <div className="poster-placeholder">
                {item.thumbnail_status === 'error' || imgFailed ? (
                  <>
                    <span className="chip chip--sm chip--pink" aria-hidden="true">
                      <AlertTriangle size={16} />
                    </span>
                    {!compact && <span>Không có ảnh bìa</span>}
                  </>
                ) : (
                  <>
                    <span className="chip chip--sm" aria-hidden="true">
                      <Film size={16} />
                    </span>
                    {!compact && <span>Đang tạo ảnh bìa</span>}
                  </>
                )}
              </div>
            )}

            {item.duration_ms > 0 && (
              <span className="poster-duration tabular">{formatDuration(item.duration_ms)}</span>
            )}
          </div>

          <div style={{ minWidth: 0, flex: compact ? 1 : undefined }}>
            {progressPct !== null && (
              <div style={{ marginTop: compact ? 0 : '10px', marginBottom: compact ? '6px' : 0 }}>
                <LinearProgress
                  variant="determinate"
                  value={progressPct}
                  aria-label="Tiến độ xem"
                />
              </div>
            )}

            <h3 className="media-title">{item.title}</h3>

            {compact && (
              <div className="media-meta-row" style={{ marginTop: '4px' }}>
                <span className={`status-pill ${statusMeta.tone}`}>
                  <StatusIcon size={11} aria-hidden="true" />
                  <span>{statusMeta.label}</span>
                </span>
                <span className="tabular">{formatBytes(item.size_bytes)}</span>
              </div>
            )}
          </div>
        </Link>

        {!compact && (
          <div className="media-meta-row">
            <span className={`status-pill ${statusMeta.tone}`}>
              <StatusIcon size={12} aria-hidden="true" />
              <span>{statusMeta.label}</span>
            </span>
            {item.width > 0 && item.height > 0 && (
              <span className="tabular">
                {item.width}×{item.height}
              </span>
            )}
            <span className="tabular">{formatBytes(item.size_bytes)}</span>
            {item.is_favorite && (
              <span
                aria-label="Yêu thích"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--neu-accent)' }}
              >
                <Star size={14} aria-hidden="true" />
              </span>
            )}
          </div>
        )}
      </Card>
    </motion.div>
  );
}

function resolveStatusDisplay(mediaStatus: string, thumbStatus: string) {
  switch (mediaStatus) {
    case 'ready':
      if (thumbStatus === 'error') {
        return { label: 'Sẵn sàng (Thiếu ảnh bìa)', tone: 'ready', icon: CheckCircle2 };
      }
      return { label: 'Sẵn sàng', tone: 'ready', icon: CheckCircle2 };
    case 'processing_metadata':
      return { label: 'Đang đọc thông số', tone: 'warning', icon: Clock };
    case 'metadata_error':
      return { label: 'Lỗi thông số', tone: 'error', icon: AlertTriangle };
    case 'missing_file':
      return { label: 'Thiếu tệp gốc', tone: 'error', icon: AlertTriangle };
    default:
      return { label: mediaStatus, tone: 'warning', icon: Clock };
  }
}
