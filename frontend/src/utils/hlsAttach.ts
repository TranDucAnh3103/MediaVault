import Hls from 'hls.js';

export function isHlsStreamUrl(url: string, mimeType?: string): boolean {
  const lowerUrl = (url || '').toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase();
  return lowerUrl.includes('.m3u8') || lowerMime.includes('mpegurl');
}

/**
 * Attaches an HLS (.m3u8) stream via hls.js (or native Safari HLS) cleanly.
 * For non-HLS streams, `<video src={url}>` handles playback natively, so this only binds when HLS is needed.
 */
export function attachHlsSource(
  video: HTMLVideoElement,
  url: string,
  onFatalError?: () => void,
): () => void {
  if (!url) return () => {};

  if (typeof video.canPlayType === 'function' && video.canPlayType('application/vnd.apple.mpegurl')) {
    video.src = url;
    return () => {
      video.removeAttribute('src');
      video.load();
    };
  }

  if (Hls.isSupported()) {
    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
    });
    let recoveredMedia = false;
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
        recoveredMedia = true;
        hls.recoverMediaError();
        return;
      }
      hls.destroy();
      onFatalError?.();
    });
    hls.loadSource(url);
    hls.attachMedia(video);
    return () => {
      hls.destroy();
    };
  }

  video.src = url;
  return () => {};
}
