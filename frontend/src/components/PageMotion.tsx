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
          <div key={idx} className="media-card">
            <div className="poster-frame">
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
