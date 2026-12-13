import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Heart } from 'lucide-react';
import { resolveApiUrl } from '../api/client';
import type { ComicItem } from '../api/types';
import { formatBytes } from '../utils/format';
import type { WatchNavState } from '../utils/libraryNav';

interface ComicCardProps {
  item: ComicItem;
  priority?: boolean;
  highlighted?: boolean;
  linkState?: WatchNavState;
}

export function ComicCard({
  item,
  priority = false,
  highlighted = false,
  linkState,
}: ComicCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const resolvedCover = item.cover_url ? resolveApiUrl(item.cover_url) : '';
  const showImage = Boolean(resolvedCover) && !imgFailed;

  return (
    <article
      data-rollback-kind="comic"
      data-rollback-id={item.id}
      data-comic-id={item.id}
      className={`media-card ${highlighted ? 'media-card--focused' : ''}`}
    >
      <Link
        to={`/comics/${item.id}`}
        state={linkState}
        className="media-card-link"
        aria-label={`Đọc ${item.title}`}
      >
        <div className="poster-frame" style={{ aspectRatio: '2 / 3' }}>
          {showImage ? (
            <img
              src={resolvedCover}
              alt={`Bìa ${item.title}`}
              width={400}
              height={600}
              loading={priority ? undefined : 'lazy'}
              decoding="async"
              className="poster-img"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <div className="poster-placeholder">
              <BookOpen size={28} aria-hidden="true" />
              <span>Truyện</span>
            </div>
          )}

          <span className="poster-badge poster-badge--tr tabular">{item.page_count} trang</span>
          {item.last_read_page > 1 && (
            <span className="poster-badge poster-badge--bl tabular">
              Trang {item.last_read_page}
            </span>
          )}
          {item.is_favorite && (
            <span className="poster-badge poster-badge--br" aria-label="Yêu thích">
              <Heart size={12} fill="currentColor" />
            </span>
          )}
        </div>

        <h3 className="media-card-title">{item.title}</h3>
        <div className="media-card-meta">
          <span className="tabular">{formatBytes(item.size_bytes)}</span>
          {item.source_folder && <span> · {item.source_folder}</span>}
        </div>
      </Link>
    </article>
  );
}
