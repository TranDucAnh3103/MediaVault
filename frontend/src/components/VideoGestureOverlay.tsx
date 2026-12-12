import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, Pause, Play, RotateCcw, RotateCw } from 'lucide-react';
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

const DOUBLE_TAP_WINDOW_MS = 240;
const SEEK_STEP_SECONDS = 10;

export function VideoGestureOverlay({
  videoRef,
  isPaused,
  dragMode = 'down-corner',
  onCornerDismiss,
  onDragTransform,
}: VideoGestureOverlayProps) {
  const surfaceRef = useRef<HTMLButtonElement | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const seekFadeTimerRef = useRef<number | null>(null);
  const pulseFadeTimerRef = useRef<number | null>(null);

  const lastTapRef = useRef<{ time: number; zone: 'left' | 'center' | 'right' } | null>(null);
  const lastDoubleHandledAtRef = useRef<number>(0);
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

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
      if (seekFadeTimerRef.current !== null) window.clearTimeout(seekFadeTimerRef.current);
      if (pulseFadeTimerRef.current !== null) window.clearTimeout(pulseFadeTimerRef.current);
      onDragTransform?.({ x: 0, y: 0, scale: 1, active: false });
    };
  }, [onDragTransform]);

  function triggerPulse(kind: 'play' | 'pause') {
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
    const v = videoRef.current;
    const delta = side === 'left' ? -SEEK_STEP_SECONDS : SEEK_STEP_SECONDS;
    if (v) {
      const duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
      const nextTime = Math.max(0, Math.min(duration, (v.currentTime || 0) + delta));
      v.currentTime = nextTime;
    }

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
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      ready: false,
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const st = dragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;

    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;

    if (!st.active) {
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
    onDragTransform?.({ x: clampedX, y: clampedY, scale, active: true });
  }

  function finishDrag(e: React.PointerEvent<HTMLButtonElement>, cancelled = false) {
    const st = dragRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const wasActive = st.active;
    const shouldDismiss = !cancelled && wasActive && st.ready;
    dragRef.current = null;

    if (typeof e.currentTarget.hasPointerCapture === 'function' && e.currentTarget.hasPointerCapture(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
    }

    if (wasActive) {
      setDragHint({ active: false, ready: false });
      onDragTransform?.({ x: 0, y: 0, scale: 1, active: false });
      window.setTimeout(() => {
        ignoreNextClickRef.current = false;
      }, 60);
      if (shouldDismiss && onCornerDismiss) {
        onCornerDismiss();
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

    if (zone !== 'center' && prev && prev.zone === zone && now - prev.time <= DOUBLE_TAP_WINDOW_MS) {
      if (singleTapTimerRef.current !== null) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = null;
      lastDoubleHandledAtRef.current = now;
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
    if (now - lastDoubleHandledAtRef.current < 160) return;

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
    lastDoubleHandledAtRef.current = now;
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
        onClick={handleSurfaceClick}
        onDoubleClick={handleSurfaceDoubleClick}
      />

      <AnimatePresence>
        {seekFeedback && (
          <motion.div
            key={`${seekFeedback.side}-${seekFeedback.id}`}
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
            key={centerPulse.id}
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
        {dragHint.active && (
          <motion.div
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
}
