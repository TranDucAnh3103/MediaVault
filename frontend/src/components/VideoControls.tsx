import { useEffect, useState, type RefObject } from 'react';
import { Maximize2, Minimize2, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { formatDuration } from '../utils/format';

export function toggleVideoFullscreen(frame: HTMLElement | null | undefined) {
  if (document.fullscreenElement === frame) {
    void document.exitFullscreen?.().catch(() => {});
  } else {
    void frame?.requestFullscreen?.().catch(() => {});
  }
}

export function VideoControls({
  videoRef, onSeekStart,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  onSeekStart?: () => void;
}) {
  const [media, setMedia] = useState({
    paused: true, currentTime: 0, duration: 0, muted: false, volume: 1,
  });
  const [fullscreen, setFullscreen] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const update = () => setMedia({
      paused: video.paused || video.ended,
      currentTime: video.currentTime,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      muted: video.muted,
      volume: video.volume,
    });
    const updateFullscreen = () => setFullscreen(document.fullscreenElement === video.parentElement);
    const events = ['play', 'pause', 'ended', 'loadedmetadata', 'durationchange', 'timeupdate', 'volumechange', 'emptied'];
    events.forEach((event) => video.addEventListener(event, update));
    document.addEventListener('fullscreenchange', updateFullscreen);
    setCanFullscreen(Boolean(video.parentElement?.requestFullscreen && document.fullscreenEnabled !== false));
    update();
    updateFullscreen();
    return () => {
      events.forEach((event) => video.removeEventListener(event, update));
      document.removeEventListener('fullscreenchange', updateFullscreen);
    };
  }, [videoRef]);

  return (
    <div className="yt-web-video-controls" role="group" aria-label="Điều khiển video">
      <button
        type="button"
        aria-label={media.paused ? 'Phát video' : 'Tạm dừng video'}
        onClick={() => {
          const video = videoRef.current;
          if (video?.paused || video?.ended) void video.play().catch(() => {});
          else video?.pause();
        }}
      >
        {media.paused ? <Play size={19} fill="currentColor" aria-hidden="true" /> : <Pause size={19} fill="currentColor" aria-hidden="true" />}
      </button>
      <input
        type="range"
        aria-label="Vị trí phát video"
        aria-valuetext={formatDuration(media.currentTime * 1000)}
        min={0}
        max={media.duration || 1}
        step="any"
        value={Math.min(media.currentTime, media.duration)}
        disabled={!media.duration}
        onChange={(event) => {
          if (!videoRef.current) return;
          onSeekStart?.();
          const currentTime = event.currentTarget.valueAsNumber;
          videoRef.current.currentTime = currentTime;
          setMedia((previous) => ({ ...previous, currentTime }));
        }}
      />
      <button
        type="button"
        aria-label={media.muted ? 'Bật âm thanh video' : 'Tắt âm thanh video'}
        onClick={() => {
          const video = videoRef.current;
          if (video) video.muted = !video.muted;
        }}
      >
        {media.muted || media.volume === 0 ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
      </button>
      <input
        className="yt-web-video-volume"
        type="range"
        aria-label="Âm lượng video"
        min={0}
        max={1}
        step={0.05}
        value={media.muted ? 0 : media.volume}
        onChange={(event) => {
          const video = videoRef.current;
          if (!video) return;
          video.volume = event.currentTarget.valueAsNumber;
          video.muted = false;
        }}
      />
      {canFullscreen && (
        <button
          type="button"
          aria-label={fullscreen ? 'Thoát toàn màn hình' : 'Video toàn màn hình'}
          onClick={() => toggleVideoFullscreen(videoRef.current?.parentElement)}
        >
          {fullscreen ? <Minimize2 size={18} aria-hidden="true" /> : <Maximize2 size={18} aria-hidden="true" />}
        </button>
      )}
    </div>
  );
}
