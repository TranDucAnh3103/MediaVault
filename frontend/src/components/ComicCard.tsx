import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Heart } from 'lucide-react';
import { resolveApiUrl } from '../api/client';
import type { ComicItem } from '../api/types';
import { formatBytes } from '../utils/format';
import { formatCompactDate } from '../utils/mediaAspect';

interface ComicCardProps {
  item: ComicItem;
  priority?: boolean;
}

export function ComicCard({ item, priority = false }: ComicCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const resolvedCover = item.cover_url ? resolveApiUrl(item.cover_url) : '';
  const showImage = Boolean(resolvedCover) && !imgFailed;
  const dateLabel = formatCompactDate(item.created_at);

  const readPct =
    item.page_count > 0 && item.last_read_page > 0
      ? Math.min(100, Math.round((item.last_read_page / item.page_count) * 100))
      : null;

  return (
    <article className="media-card">
      <Link to={`/comics/${item.id}`} className="media-card-link" aria-label={`Đọc ${item.title}`}>
        <div className="poster-frame poster-frame--comic">
          {showImage ? (
            <img
              className="poster-img"
              src={resolvedCover}
              alt={`Bìa ${item.title}`}
              width={360}
              height={480}
              loading={priority ? undefined : 'lazy'}
              decoding="async"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <div className="poster-placeholder">
              <BookOpen size={24} aria-hidden="true" />
              <span>Chưa có trang</span>
            </div>
          )}

          <span className="poster-duration tabular">{item.page_count} trang</span>

          {readPct !== null && (
            <div
              className="yt-progress-track"
              role="progressbar"
              aria-valuenow={readPct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Tiến độ đọc"
            >
              <div className="yt-progress-fill" style={{ width: `${readPct}%` }} />
            </div>
          )}
        </div>

        <h3 className="media-title">{item.title}</h3>
        <div className="media-meta-row">
          <span className="tabular">{formatBytes(item.size_bytes)}</span>
          {dateLabel && (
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
      </Link>
    </article>
  );
}
