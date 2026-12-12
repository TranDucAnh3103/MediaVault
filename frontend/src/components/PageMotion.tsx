import React from 'react';
import { motion } from 'motion/react';
import { Card, Skeleton } from '@mui/material';
import { PAGE_TRANSITION, TAB_TRANSITION } from '../theme/motionTokens';

export function PageTransition({ children }: { children: React.ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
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
      initial={{ opacity: 0, x: 10 }}
      animate={{ opacity: 1, x: 0 }}
      transition={TAB_TRANSITION}
    >
      {children}
    </motion.div>
  );
}

export function MediaGridSkeleton({
  count = 4,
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
      <div className="media-grid media-grid--compact-mobile">
        {Array.from({ length: count }, (_, idx) => (
          <Card key={idx} className="media-card">
            <div className="poster-frame">
              <Skeleton
                variant="rounded"
                animation="wave"
                width="100%"
                height="100%"
                sx={{ borderRadius: '0.8rem', bgcolor: 'rgba(208, 208, 208, 0.45)' }}
              />
            </div>
            <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <Skeleton
                variant="text"
                width="82%"
                height={22}
                sx={{ bgcolor: 'rgba(208, 208, 208, 0.5)' }}
              />
              <Skeleton
                variant="text"
                width="48%"
                height={18}
                sx={{ bgcolor: 'rgba(208, 208, 208, 0.4)' }}
              />
            </div>
          </Card>
        ))}
      </div>
    </section>
  );
}
