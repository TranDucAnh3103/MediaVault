export interface BrowserPlaybackSupport {
  canPlay: boolean;
  confidence: 'probably' | 'maybe' | 'unsupported';
  smooth: boolean;
  powerEfficient: boolean;
}

export async function probeBrowserPlaybackSupport(
  mimeType: string,
  codecHint?: string,
  width?: number,
  height?: number,
  bitrate?: number,
): Promise<BrowserPlaybackSupport> {
  const probeType = codecHint || mimeType;
  if (typeof document === 'undefined' || !probeType) {
    return { canPlay: true, confidence: 'maybe', smooth: true, powerEfficient: true };
  }

  const video = document.createElement('video');
  const raw = typeof video.canPlayType === 'function' ? video.canPlayType(probeType) : '';

  let confidence: 'probably' | 'maybe' | 'unsupported' = 'unsupported';
  if (raw === 'probably') {
    confidence = 'probably';
  } else if (raw === 'maybe') {
    confidence = 'maybe';
  }

  if (confidence === 'unsupported' && mimeType && mimeType !== probeType) {
    const baseRaw = typeof video.canPlayType === 'function' ? video.canPlayType(mimeType) : '';
    if (baseRaw === 'probably') confidence = 'probably';
    else if (baseRaw === 'maybe') confidence = 'maybe';
  }

  let smooth = true;
  let powerEfficient = true;
  if (
    typeof navigator !== 'undefined' &&
    navigator.mediaCapabilities &&
    typeof navigator.mediaCapabilities.decodingInfo === 'function' &&
    width &&
    height
  ) {
    try {
      const info = await navigator.mediaCapabilities.decodingInfo({
        type: 'file',
        video: {
          contentType: probeType,
          width,
          height,
          bitrate: bitrate && bitrate > 0 ? bitrate : 2_000_000,
          framerate: 30,
        },
      });
      if (!info.supported && confidence === 'unsupported') {
        return { canPlay: false, confidence: 'unsupported', smooth: false, powerEfficient: false };
      }
      smooth = info.smooth;
      powerEfficient = info.powerEfficient;
      if (info.supported && confidence === 'unsupported') {
        confidence = 'maybe';
      }
    } catch {
      // Fallback safely to canPlayType result.
    }
  }

  return {
    canPlay: confidence !== 'unsupported',
    confidence,
    smooth,
    powerEfficient,
  };
}
