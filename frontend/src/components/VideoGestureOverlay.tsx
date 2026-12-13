import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, FastForward, Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
import { PANEL_TRANSITION, SPRING_PRESS } from '../theme/motionTokens';

export interface VideoDragTransform {
  x: number;
  y: number;
  scale: number;
  active: boolean;
}

interface VideoGestureOverlayProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  isPaused: boolean;
  dragMode?: 'down-corner' | 'right-corner';
  onCornerDismiss?: () => void;
  onDragTransform?: (next: VideoDragTransform) => void;
  onHoldSpeedChange?: (holding2x: boolean) => void;
  onSeekStart?: () => void;
}

interface SeekFeedback {
  id: number;
  side: 'left' | 'right';
  seconds: number;
}

interface CenterPulse {
  id: number;
  kind: 'play' | 'pause';
}

const DOUBLE_TAP_WINDOW_MS = 300;
const SEEK_COMBO_WINDOW_MS = 750;
const SEEK_STEP_SECONDS = 10;
const HOLD_2X_DELAY_MS = 300;

function isCoarseTouchDevice(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: none) and (pointer: coarse)').matches
  );
}

export const VideoGestureOverlay = React.memo(function VideoGestureOverlay({
  videoRef,
  isPaused,
  dragMode = 'down-corner',
  onCornerDismiss,
  onDragTransform,
  onHoldSpeedChange,
  onSeekStart,
}: VideoGestureOverlayProps) {
  const surfaceRef = useRef<HTMLButtonElement | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const seekFadeTimerRef = useRef<number | null>(null);
  const pulseFadeTimerRef = useRef<number | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const holdActiveRef = useRef<boolean>(false);
  const lastPointerTypeRef = useRef<string>('mouse');

  const onCornerDismissRef = useRef(onCornerDismiss);
  onCornerDismissRef.current = onCornerDismiss;
  const onDragTransformRef = useRef(onDragTransform);
  onDragTransformRef.current = onDragTransform;
  const onHoldSpeedChangeRef = useRef(onHoldSpeedChange);
  onHoldSpeedChangeRef.current = onHoldSpeedChange;
  const onSeekStartRef = useRef(onSeekStart);
  onSeekStartRef.current = onSeekStart;

  const lastTapRef = useRef<{ time: number; zone: 'left' | 'center' | 'right' } | null>(null);
  const activeSeekComboRef = useRef<{ side: 'left' | 'right'; expiresAt: number } | null>(null);
  const pendingSeekTargetRef = useRef<{ target: number; expiresAt: number } | null>(null);
  const lastClickDoubleSeekAtRef = useRef<number>(0);
  const ignoreNextClickRef = useRef<boolean>(false);

  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
    ready: boolean;
  } | null>(null);

  const [seekFeedback, setSeekFeedback] = useState<SeekFeedback | null>(null);
  const [centerPulse, setCenterPulse] = useState<CenterPulse | null>(null);
  const [dragHint, setDragHint] = useState<{ active: boolean; ready: boolean }>({
    active: false,
    ready: false,
  });
  const [holding2x, setHolding2x] = useState(false);

  function clearHold2x(notify = true) {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (holdActiveRef.current) {
      holdActiveRef.current = false;
      setHolding2x(false);
      if (notify) {
        onHoldSpeedChangeRef.current?.(false);
      }
    }
  }

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
      if (seekFadeTimerRef.current !== null) window.clearTimeout(seekFadeTimerRef.current);
      if (pulseFadeTimerRef.current !== null) window.clearTimeout(pulseFadeTimerRef.current);
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      onDragTransformRef.current?.({ x: 0, y: 0, scale: 1, active: false });
    };
  }, []);

  function isTouchOrCoarsePointer(): boolean {
    return lastPointerTypeRef.current === 'touch' || isCoarseTouchDevice();
  }

  function triggerPulse(kind: 'play' | 'pause') {
    if (isTouchOrCoarsePointer()) {
      return;
    }
    if (pulseFadeTimerRef.current !== null) {
      window.clearTimeout(pulseFadeTimerRef.current);
    }
    setCenterPulse({ id: Date.now(), kind });
    pulseFadeTimerRef.current = window.setTimeout(() => {
      setCenterPulse(null);
    }, 520);
  }

  function togglePlayPause() {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
      triggerPulse('play');
    } else {
      v.pause();
      triggerPulse('pause');
    }
  }

  function seekBy(side: 'left' | 'right') {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
    if (pulseFadeTimerRef.current !== null) {
      window.clearTimeout(pulseFadeTimerRef.current);
      pulseFadeTimerRef.current = null;
    }
    setCenterPulse(null);

    onSeekStartRef.current?.();

    const v = videoRef.current;
    const delta = side === 'left' ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS;
    if (v) {
      const now = Date.now();
      const duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
      const baseTime =
        pendingSeekTargetRef.current && now <= pendingSeekTargetRef.current.expiresAt && v.seeking
          ? pendingSeekTargetRef.current.target
          : v.currentTime || 0;
      const nextTime = Math.max(0, Math.min(duration, baseTime + delta));
      pendingSeekTargetRef.current = { target: nextTime, expiresAt: now + 900 };
      v.currentTime = nextTime;
    }

    activeSeekComboRef.current = { side, expiresAt: Date.now() + SEEK_COMBO_WINDOW_MS };

    if (seekFadeTimerRef.current !== null) {
      window.clearTimeout(seekFadeTimerRef.current);
    }
    setSeekFeedback((prev) => {
      const nextTotal =
        prev && prev.side === side ? prev.seconds + SEEK_STEP_SECONDS : SEEK_STEP_SECONDS;
      return { id: Date.now(), side, seconds: nextTotal };
    });
    seekFadeTimerRef.current = window.setTimeout(() => {
      setSeekFeedback(null);
      activeSeekComboRef.current = null;
    }, 700);
  }

  function resolveZone(clientX: number): 'left' | 'center' | 'right' {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) {
      return 'center';
    }
    const relX = (clientX - rect.left) / rect.width;
    if (relX < 0.35) return 'left';
    if (relX > 0.65) return 'right';
    return 'center';
  }

  function handlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (e.pointerType) {
      lastPointerTypeRef.current = e.pointerType;
    }
    clearHold2x();

    const now = Date.now();
    const zone = resolveZone(e.clientX);
    if (
      singleTapTimerRef.current !== null &&
      ((zone !== 'center' && lastTapRef.current?.zone === zone && now - lastTapRef.current.time <= DOUBLE_TAP_WINDOW_MS) ||
        (zone !== 'center' &&
          activeSeekComboRef.current &&
          activeSeekComboRef.current.side === zone &&
          now <= activeSeekComboRef.current.expiresAt))
    ) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }

    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      ready: false,
    };

    const rect = surfaceRef.current?.getBoundingClientRect();
    const isRightSide = !rect || rect.width <= 0 ? true : (e.clientX - rect.left) / rect.width >= 0.5;
    if (isRightSide && onHoldSpeedChangeRef.current) {
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        if (!dragRef.current || dragRef.current.active) return;
        holdActiveRef.current = true;
        ignoreNextClickRef.current = true;
        setHolding2x(true);
        onHoldSpeedChangeRef.current?.(true);
      }, HOLD_2X_DELAY_MS);
    }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const st = dragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;

    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (!holdActiveRef.current && Math.hypot(dx, dy) > 12 && holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }

    if (!st.active) {
      if (holdActiveRef.current) return;
      const shouldStart =
        dragMode === 'down-corner'
          ? dy > 18 && dy > Math.abs(dx) * 0.6
          : dx > 22 && dx > Math.abs(dy) * 1.15;
      if (!shouldStart) return;

      st.active = true;
      ignoreNextClickRef.current = true;
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      if (typeof e.currentTarget.setPointerCapture === 'function') {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore pointer capture errors
        }
      }
    }

    const clampedX = dragMode === 'right-corner' ? Math.max(0, Math.min(220, dx)) : Math.max(-140, Math.min(180, dx));
    const clampedY = dragMode === 'down-corner' ? Math.max(0, Math.min(220, dy)) : Math.max(-80, Math.min(160, dy));
    const distance = Math.hypot(clampedX, clampedY);
    const scale = Math.max(0.58, 1 - distance / 380);
    const ready =
      dragMode === 'down-corner'
        ? clampedY > 95 || distance > 115
        : clampedX > 95 || (clampedX > 70 && clampedY > 45);

    st.ready = ready;
    setDragHint({ active: true, ready });
    onDragTransformRef.current?.({ x: clampedX, y: clampedY, scale, active: true });
  }

  function finishDrag(e: React.PointerEvent<HTMLButtonElement>, cancelled = false) {
    const st = dragRef.current;
    const wasHolding2x = holdActiveRef.current;
    clearHold2x();
    if (!st || st.pointerId !== e.pointerId) return;
    const wasActive = st.active;
    const shouldDismiss = !cancelled && wasActive && st.ready;
    dragRef.current = null;

    if (wasHolding2x) {
      window.setTimeout(() => {
        ignoreNextClickRef.current = false;
      }, 60);
      return;
    }

    if (typeof e.currentTarget.hasPointerCapture === 'function' && e.currentTarget.hasPointerCapture(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
    }

    if (wasActive) {
      setDragHint({ active: false, ready: false });
      onDragTransformRef.current?.({ x: 0, y: 0, scale: 1, active: false });
      window.setTimeout(() => {
        ignoreNextClickRef.current = false;
      }, 60);
      if (shouldDismiss && onCornerDismissRef.current) {
        onCornerDismissRef.current();
      }
    }
  }

  function handleSurfaceClick(e: React.MouseEvent<HTMLButtonElement>) {
    if (ignoreNextClickRef.current) {
      ignoreNextClickRef.current = false;
      return;
    }

    const now = Date.now();
    const zone = resolveZone(e.clientX);
    const prev = lastTapRef.current;

    if (
      zone !== 'center' &&
      activeSeekComboRef.current &&
      activeSeekComboRef.current.side === zone &&
      now <= activeSeekComboRef.current.expiresAt
    ) {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = null;
      lastClickDoubleSeekAtRef.current = now;
      seekBy(zone);
      return;
    }

    if (zone !== 'center' && prev && prev.zone === zone && now - prev.time <= DOUBLE_TAP_WINDOW_MS) {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = null;
      lastClickDoubleSeekAtRef.current = now;
      seekBy(zone);
      return;
    }

    if (zone === 'center') {
      lastTapRef.current = { time: now, zone };
      togglePlayPause();
      return;
    }

    lastTapRef.current = { time: now, zone };
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = null;
      togglePlayPause();
    }, DOUBLE_TAP_WINDOW_MS);
  }

  function handleSurfaceDoubleClick(e: React.MouseEvent<HTMLButtonElement>) {
    const now = Date.now();
    if (now - lastClickDoubleSeekAtRef.current < 350) return;

    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }

    const rect = surfaceRef.current?.getBoundingClientRect();
    let side: 'left' | 'right' = 'right';
    if (rect && rect.width > 0) {
      side = e.clientX - rect.left < rect.width * 0.45 ? 'left' : 'right';
    } else if (e.clientX > 0 && e.clientX < 150) {
      side = 'left';
    }
    lastTapRef.current = null;
    seekBy(side);
  }

  return (
    <div className="yt-video-gesture-layer">
      <button
        ref={surfaceRef}
        type="button"
        tabIndex={-1}
        className={`yt-video-gesture-surface ${
          dragMode === 'right-corner' ? 'yt-video-gesture-surface--right' : 'yt-video-gesture-surface--down'
        }`}
        aria-label={
          isPaused
            ? 'Chạm để phát video, nhấn đúp trái hoặc phải để tua 10 giây, kéo về góc để quay lại'
            : 'Chạm để tạm dừng video, nhấn đúp trái hoặc phải để tua 10 giây, kéo về góc để quay lại'
        }
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishDrag(e, false)}
        onPointerCancel={(e) => finishDrag(e, true)}
        onTouchStart={() => {
          lastPointerTypeRef.current = 'touch';
        }}
        onClick={handleSurfaceClick}
        onDoubleClick={handleSurfaceDoubleClick}
      />

      <AnimatePresence>
        {seekFeedback && (
          <motion.div
            key={seekFeedback.side}
            className={`yt-gesture-seek-badge yt-gesture-seek-badge--${seekFeedback.side}`}
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.92 }}
            transition={PANEL_TRANSITION}
            aria-live="polite"
          >
            {seekFeedback.side === 'left' ? (
              <>
                <RotateCcw size={20} aria-hidden="true" />
                <span className="tabular">-{seekFeedback.seconds} giây</span>
              </>
            ) : (
              <>
                <RotateCw size={20} aria-hidden="true" />
                <span className="tabular">+{seekFeedback.seconds} giây</span>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {centerPulse && (
          <motion.div
            key="center-pulse"
            className="yt-gesture-center-badge"
            initial={{ opacity: 0.9, scale: 0.72 }}
            animate={{ opacity: 1, scale: 1.04 }}
            exit={{ opacity: 0, scale: 1.18 }}
            transition={SPRING_PRESS}
            aria-hidden="true"
          >
            {centerPulse.kind === 'play' ? <Play size={26} fill="currentColor" /> : <Pause size={26} fill="currentColor" />}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {holding2x && (
          <motion.div
            key="speed-2x-badge"
            className="yt-gesture-speed-badge"
            initial={{ opacity: 0, y: -8, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.92 }}
            transition={PANEL_TRANSITION}
            aria-live="polite"
            style={{
              position: 'absolute',
              top: '14px',
              left: 0,
              right: 0,
              marginInline: 'auto',
              width: 'fit-content',
              zIndex: 12,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              borderRadius: '999px',
              background: 'var(--accent-lime, #c8ff3c)',
              color: '#17154a',
              border: '2px solid #17154a',
              boxShadow: '0 3px 0 #17154a',
              fontWeight: 800,
              fontSize: '0.84rem',
              pointerEvents: 'none',
            }}
          >
            <FastForward size={14} aria-hidden="true" />
            <span>Tốc độ 2×</span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {dragHint.active && (
          <motion.div
            key="corner-drag-hint"
            className={`yt-gesture-corner-hint ${dragHint.ready ? 'is-ready' : ''}`}
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={PANEL_TRANSITION}
            aria-live="polite"
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{dragHint.ready ? 'Thả để quay lại Thư viện' : 'Kéo thêm về góc để quay lại'}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
