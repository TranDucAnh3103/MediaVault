import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Checkbox } from '@mui/material';
import { AlertTriangle, Clock, Film, Heart } from 'lucide-react';
import { resolveApiUrl } from '../api/client';
import type { MediaItem } from '../api/types';
import { formatBytes, formatDuration } from '../utils/format';
import type { WatchNavState } from '../utils/libraryNav';
import { formatCompactDate, formatResolutionLabel, isPortraitMedia } from '../utils/mediaAspect';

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

  const portrait = isPortraitMedia(item);
  const resLabel = formatResolutionLabel(item.width, item.height);
  const dateLabel = formatCompactDate(item.created_at);
  const statusMeta = item.media_status !== 'ready' ? resolveNonReadyStatus(item.media_status) : null;

  const progressPct =
    typeof progressMs === 'number' && item.duration_ms > 0
      ? Math.min(100, Math.round((progressMs / item.duration_ms) * 100))
      : null;

  return (
    <article
      data-rollback-kind={portrait ? 'short' : 'video'}
      data-rollback-id={item.id}
      data-media-id={item.id}
      className={`media-card ${compact ? 'media-card--list' : ''} ${highlighted ? 'media-card--focused' : ''}`}
      style={{
        outline: selected && !highlighted ? '2px solid var(--focus-ring)' : undefined,
        outlineOffset: selected && !highlighted ? '4px' : undefined,
      }}
    >
      {selectable && onToggleSelect && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: compact ? 0 : '6px',
          }}
        >
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              cursor: 'pointer',
              fontSize: '0.82rem',
              fontWeight: 600,
              color: 'var(--text-primary)',
            }}
          >
            <Checkbox
              size="small"
              checked={selected}
              onChange={() => onToggleSelect(item.id)}
              slotProps={{ input: { 'aria-label': `Chọn ${item.title}` } }}
            />
            <span>Chọn</span>
          </label>
          <span className="tabular" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            {formatBytes(item.size_bytes)}
          </span>
        </div>
      )}

      <Link
        to={`/watch/${item.id}`}
        state={linkState}
        className="media-card-link"
        aria-label={`Mở ${item.title}`}
      >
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
                  <AlertTriangle size={20} aria-hidden="true" />
                  {!compact && <span>Không có ảnh bìa</span>}
                </>
              ) : (
                <>
                  <Film size={20} aria-hidden="true" />
                  {!compact && <span>Đang tạo ảnh bìa</span>}
                </>
              )}
            </div>
          )}

          {portrait && <span className="poster-format-badge">9:16</span>}

          {item.duration_ms > 0 && (
            <span className="poster-duration tabular">{formatDuration(item.duration_ms)}</span>
          )}

          {progressPct !== null && (
            <div className="yt-progress-track" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100} aria-label="Tiến độ xem">
              <div className="yt-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          )}
        </div>

        <div style={{ minWidth: 0, flex: compact ? 1 : undefined }}>
          <h3 className="media-title">{item.title}</h3>

          <div className="media-meta-row">
            {resLabel && <span className="tabular">{resLabel}</span>}
            {resLabel && <span aria-hidden="true">·</span>}
            <span className="tabular">{formatBytes(item.size_bytes)}</span>
            {!compact && dateLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{dateLabel}</span>
              </>
            )}
            {item.is_favorite && (
              <span
                aria-label="Yêu thích"
                style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--yt-red)' }}
              >
                <Heart size={13} fill="currentColor" aria-hidden="true" />
              </span>
            )}
          </div>

          {statusMeta && (
            <div style={{ marginTop: '6px' }}>
              <span className={`status-pill ${statusMeta.tone}`}>
                <statusMeta.icon size={12} aria-hidden="true" />
                <span>{statusMeta.label}</span>
              </span>
            </div>
          )}
        </div>
      </Link>
    </article>
  );
}

function resolveNonReadyStatus(mediaStatus: string) {
  switch (mediaStatus) {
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
