import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Heart, Image as ImageIcon } from 'lucide-react';
import { resolveApiUrl } from '../api/client';
import type { ImageItem } from '../api/types';
import { formatBytes } from '../utils/format';
import type { WatchNavState } from '../utils/libraryNav';

interface ImageCardProps {
  item: ImageItem;
  priority?: boolean;
  highlighted?: boolean;
  linkState?: WatchNavState;
}

export function ImageCard({
  item,
  priority = false,
  highlighted = false,
  linkState,
}: ImageCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const thumbSrc = item.thumb_url ? resolveApiUrl(item.thumb_url) : '';
  const hasDims = item.width > 0 && item.height > 0;

  return (
    <article
      data-rollback-kind="image"
      data-rollback-id={item.id}
      data-image-id={item.id}
      className={`media-card ${highlighted ? 'media-card--focused' : ''}`}
    >
      <Link
        to={`/images/${item.id}`}
        state={linkState}
        className="media-card-link"
        aria-label={`Xem ${item.title}`}
      >
        <div className="poster-frame" style={{ aspectRatio: '4 / 5' }}>
          {!imgFailed && thumbSrc ? (
            <img
              src={thumbSrc}
              alt={item.title}
              width={item.width || 480}
              height={item.height || 600}
              loading={priority ? undefined : 'lazy'}
              decoding="async"
              className="poster-img"
              onError={() => setImgFailed(true)}
            />
          ) : (
            <div className="poster-placeholder">
              <ImageIcon size={28} aria-hidden="true" />
              <span>Hình ảnh</span>
            </div>
          )}

          {hasDims && (
            <span className="poster-badge poster-badge--tr">
              {item.width}×{item.height}
            </span>
          )}
          <span className="poster-badge poster-badge--bl tabular">{formatBytes(item.size_bytes)}</span>
          {item.is_favorite && (
            <span className="poster-badge poster-badge--br" aria-label="Yêu thích">
              <Heart size={12} fill="currentColor" />
            </span>
          )}
        </div>

        <h3 className="media-card-title">{item.title}</h3>
      </Link>
    </article>
  );
}
