import React from 'react';
import { motion } from 'motion/react';
import { Skeleton } from '@mui/material';
import { PAGE_TRANSITION, TAB_TRANSITION } from '../theme/motionTokens';

export function PageTransition({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={PAGE_TRANSITION}
      style={{ willChange: 'transform, opacity' }}
    >
      {children}
    </motion.div>
  );
}

export function TabPanelMotion({
  tabKey,
  children,
}: {
  tabKey: string;
  children: React.ReactNode;
}) {
  return (
    <motion.div
      key={tabKey}
      initial={{ opacity: 0, x: 8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={TAB_TRANSITION}
    >
      {children}
    </motion.div>
  );
}

export function MediaGridSkeleton({
  count = 8,
  label = 'Đang tải thư viện',
  variant = 'grid',
}: {
  count?: number;
  label?: string;
  variant?: 'grid' | 'portrait' | 'list';
}) {
  if (variant === 'list') {
    return <ListRowsSkeleton count={count} label={label} />;
  }

  return (
    <section aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div className={variant === 'portrait' ? 'yt-shorts-grid' : 'yt-grid'}>
        {Array.from({ length: count }, (_, idx) => (
          <div key={idx} className="media-card">
            <div className={`poster-frame ${variant === 'portrait' ? 'poster-frame--portrait' : ''}`}>
              <Skeleton
                variant="rectangular"
                animation="wave"
                width="100%"
                height="100%"
                sx={{ bgcolor: 'var(--bg-chip)' }}
              />
            </div>
            <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <Skeleton variant="text" width="84%" height={20} sx={{ bgcolor: 'var(--bg-chip)' }} />
              <Skeleton variant="text" width="52%" height={16} sx={{ bgcolor: 'var(--bg-chip)' }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function ComicGridSkeleton({
  count = 6,
  label = 'Đang tải danh sách truyện',
}: {
  count?: number;
  label?: string;
}) {
  return (
    <section aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div className="yt-comics-grid">
        {Array.from({ length: count }, (_, idx) => (
          <div key={idx} className="media-card">
            <div className="poster-frame poster-frame--comic">
              <Skeleton
                variant="rectangular"
                animation="wave"
                width="100%"
                height="100%"
                sx={{ bgcolor: 'var(--bg-chip)' }}
              />
            </div>
            <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <Skeleton variant="text" width="86%" height={20} sx={{ bgcolor: 'var(--bg-chip)' }} />
              <Skeleton variant="text" width="48%" height={16} sx={{ bgcolor: 'var(--bg-chip)' }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function ListRowsSkeleton({
  count = 6,
  label = 'Đang tải danh sách',
}: {
  count?: number;
  label?: string;
}) {
  return (
    <section aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        {Array.from({ length: count }, (_, idx) => (
          <div key={idx} className="media-card media-card--list" style={{ pointerEvents: 'none' }}>
            <div className="poster-frame">
              <Skeleton
                variant="rectangular"
                animation="wave"
                width="100%"
                height="100%"
                sx={{ bgcolor: 'var(--bg-chip)' }}
              />
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <Skeleton variant="text" width="76%" height={22} sx={{ bgcolor: 'var(--bg-chip)' }} />
              <Skeleton variant="text" width="46%" height={16} sx={{ bgcolor: 'var(--bg-chip)' }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function ManageListSkeleton({
  count = 6,
  kind = 'video',
  label = 'Đang tải danh sách quản lý',
}: {
  count?: number;
  kind?: 'video' | 'comic';
  label?: string;
}) {
  return (
    <section aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div className="yt-stack" style={{ gap: 8 }}>
        {Array.from({ length: count }, (_, idx) => (
          <div key={idx} className="yt-manage-row" style={{ pointerEvents: 'none' }}>
            <Skeleton variant="rounded" width={20} height={20} sx={{ bgcolor: 'var(--bg-chip)', justifySelf: 'center' }} />
            <div className={`yt-manage-thumb ${kind === 'comic' ? 'yt-manage-thumb--comic' : ''}`}>
              <Skeleton variant="rectangular" animation="wave" width="100%" height="100%" sx={{ bgcolor: 'var(--bg-chip)' }} />
            </div>
            <div className="yt-manage-info" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <Skeleton variant="text" width="72%" height={20} sx={{ bgcolor: 'var(--bg-chip)' }} />
              <Skeleton variant="text" width="50%" height={16} sx={{ bgcolor: 'var(--bg-chip)' }} />
            </div>
            <div className="yt-manage-actions">
              <Skeleton variant="rounded" width={40} height={34} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px' }} />
              <Skeleton variant="rounded" width={92} height={34} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px' }} />
              <Skeleton variant="rounded" width={68} height={34} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px' }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function WatchPageSkeleton({ label = 'Đang tải trình phát video' }: { label?: string }) {
  return (
    <section className="yt-watch-layout" aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div>
        <div className="yt-watch-player-sticky">
          <div className="yt-player-shell">
            <div className="yt-player-frame yt-player-frame--landscape">
              <Skeleton variant="rectangular" animation="wave" width="100%" height="100%" sx={{ bgcolor: 'var(--bg-chip)' }} />
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '12px' }}>
          <Skeleton variant="text" width="68%" height={30} sx={{ bgcolor: 'var(--bg-chip)' }} />
          <Skeleton variant="text" width="44%" height={18} sx={{ bgcolor: 'var(--bg-chip)' }} />
          <div style={{ display: 'flex', gap: '8px', overflow: 'hidden' }}>
            <Skeleton variant="rounded" width={104} height={36} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px', flexShrink: 0 }} />
            <Skeleton variant="rounded" width={112} height={36} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px', flexShrink: 0 }} />
            <Skeleton variant="rounded" width={144} height={36} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px', flexShrink: 0 }} />
          </div>
        </div>
      </div>
      <aside aria-label="Đang tải video liên quan">
        <Skeleton variant="text" width={160} height={26} sx={{ bgcolor: 'var(--bg-chip)', marginBottom: '12px' }} />
        <ListRowsSkeleton count={4} label="Đang tải video liên quan" />
      </aside>
    </section>
  );
}

export function ShortsStageSkeleton({ label = 'Đang tải Shorts 9:16' }: { label?: string }) {
  return (
    <section className="yt-shorts-stage-wrap" aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div className="yt-shorts-slide" style={{ width: '100%' }}>
        <div className="yt-shorts-player-wrap">
          <div className="yt-shorts-player-card">
            <Skeleton variant="rectangular" animation="wave" width="100%" height="100%" sx={{ bgcolor: 'var(--bg-chip)' }} />
            <div className="yt-shorts-overlay-bottom" style={{ background: 'transparent' }}>
              <Skeleton variant="text" width="70%" height={24} sx={{ bgcolor: 'var(--bg-chip-hover)' }} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function CardGridSkeleton({
  count = 4,
  label = 'Đang tải danh sách',
}: {
  count?: number;
  label?: string;
}) {
  return (
    <section aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div className="yt-grid">
        {Array.from({ length: count }, (_, idx) => (
          <div key={idx} className="yt-panel" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <Skeleton variant="text" width="60%" height={24} sx={{ bgcolor: 'var(--bg-chip)' }} />
            <Skeleton variant="text" width="88%" height={18} sx={{ bgcolor: 'var(--bg-chip)' }} />
            <Skeleton variant="text" width="40%" height={16} sx={{ bgcolor: 'var(--bg-chip)' }} />
          </div>
        ))}
      </div>
    </section>
  );
}

export function ComicReaderSkeleton({ label = 'Đang tải truyện' }: { label?: string }) {
  return (
    <section className="yt-reader-page" aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div className="yt-reader-bar yt-reader-hud-top">
        <Skeleton variant="rounded" width={140} height={36} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px' }} />
        <Skeleton variant="rounded" width={110} height={36} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '8px' }} />
      </div>
      <div className="yt-comic-strip" style={{ maxWidth: '760px', padding: '0 12px' }}>
        <div className="yt-comic-page-figure" style={{ aspectRatio: '3 / 4' }}>
          <Skeleton variant="rectangular" animation="wave" width="100%" height="100%" sx={{ bgcolor: 'var(--bg-chip)' }} />
        </div>
      </div>
    </section>
  );
}

export function AdminOverviewSkeleton({ label = 'Đang tải thông số hệ thống' }: { label?: string }) {
  return (
    <section className="yt-stack" aria-busy="true" aria-label={label}>
      <span className="sr-only" role="status">
        {label}...
      </span>
      <div className="yt-stat-grid">
        {Array.from({ length: 4 }, (_, idx) => (
          <div key={idx} className="yt-panel" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <Skeleton variant="text" width="54%" height={16} sx={{ bgcolor: 'var(--bg-chip)' }} />
            <Skeleton variant="text" width="72%" height={28} sx={{ bgcolor: 'var(--bg-chip)' }} />
          </div>
        ))}
      </div>
      <div className="yt-panel" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <Skeleton variant="text" width="42%" height={24} sx={{ bgcolor: 'var(--bg-chip)' }} />
        <Skeleton variant="rounded" width="100%" height={12} sx={{ bgcolor: 'var(--bg-chip)', borderRadius: '9999px' }} />
        <Skeleton variant="text" width="60%" height={18} sx={{ bgcolor: 'var(--bg-chip)' }} />
      </div>
    </section>
  );
}
