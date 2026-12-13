import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Checkbox } from '@mui/material';
import { AlertTriangle, Film, Heart } from 'lucide-react';
import { resolveApiUrl } from '../api/client';
import type { MediaItem } from '../api/types';
import { formatBytes, formatDuration } from '../utils/format';
import type { WatchNavState } from '../utils/libraryNav';

interface ShortCardProps {
  item: MediaItem;
  priority?: boolean;
  selectable?: boolean;
  selected?: boolean;
  highlighted?: boolean;
  linkState?: WatchNavState;
  onToggleSelect?: (id: string) => void;
}

export function ShortCard({
  item,
  priority = false,
  selectable = false,
  selected = false,
  highlighted = false,
  linkState,
  onToggleSelect,
}: ShortCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const resolvedPoster = item.poster_url ? resolveApiUrl(item.poster_url) : '';
  const showImage = item.thumbnail_status === 'ready' && Boolean(resolvedPoster) && !imgFailed;
  const posterW = item.thumbnail_width && item.thumbnail_width > 0 ? item.thumbnail_width : 360;
  const posterH = item.thumbnail_height && item.thumbnail_height > 0 ? item.thumbnail_height : 640;

  return (
    <article
      data-rollback-kind="short"
      data-rollback-id={item.id}
      data-media-id={item.id}
      className={`media-card ${highlighted ? 'media-card--focused' : ''}`}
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
            marginBottom: '6px',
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
          <span className="tabular" style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
            {formatBytes(item.size_bytes)}
          </span>
        </div>
      )}

      <Link
        to={`/shorts/${item.id}`}
        state={linkState}
        className="media-card-link"
        aria-label={`Mở Shorts ${item.title}`}
      >
        <div className="poster-frame poster-frame--portrait">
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
                  <span>Không có ảnh bìa</span>
                </>
              ) : (
                <>
                  <Film size={20} aria-hidden="true" />
                  <span>Đang tạo ảnh bìa</span>
                </>
              )}
            </div>
          )}

          {item.duration_ms > 0 && (
            <span className="poster-duration tabular">{formatDuration(item.duration_ms)}</span>
          )}
        </div>

        <h3 className="media-title">{item.title}</h3>
        <div className="media-meta-row">
          <span className="tabular">{formatBytes(item.size_bytes)}</span>
          {item.is_favorite && (
            <span
              aria-label="Yêu thích"
              style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--yt-red)' }}
            >
              <Heart size={13} fill="currentColor" aria-hidden="true" />
            </span>
          )}
        </div>
      </Link>
    </article>
  );
}
