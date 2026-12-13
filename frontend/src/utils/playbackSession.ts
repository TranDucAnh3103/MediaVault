const SESSION_RATE_KEY = 'mediavault.session_playback_rate';
const SESSION_MUTED_KEY = 'mediavault.session_muted';
const BOOST_COOKIE_NAME = 'mv_stream_boost';

export const SESSION_MUTED_EVENT = 'mediavault:session-muted';
export const ALLOWED_PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;

export function getSessionMuted(fallback = false): boolean {
  try {
    const raw = sessionStorage.getItem(SESSION_MUTED_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // Ignore storage access errors
  }
  return fallback;
}

export function setSessionMuted(muted: boolean): void {
  try {
    sessionStorage.setItem(SESSION_MUTED_KEY, muted ? '1' : '0');
  } catch {
    // Ignore storage access errors
  }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<boolean>(SESSION_MUTED_EVENT, { detail: muted }));
    }
  } catch {
    // Ignore event dispatch errors
  }
}

export function getSessionPlaybackRate(fallback = 1): number {
  try {
    const raw = sessionStorage.getItem(SESSION_RATE_KEY);
    if (raw) {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 2.5) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return fallback;
}

export function setSessionPlaybackRate(rate: number): void {
  if (!Number.isFinite(rate) || rate <= 0) return;
  try {
    sessionStorage.setItem(SESSION_RATE_KEY, String(rate));
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Updates the mv_stream_boost cookie so subsequent HTTP Range requests receive
 * 1.5x (or admin-configured) chunk sizes while 2x speed is active, without
 * changing the <video src> attribute.
 */
export function syncStreamBoostCookie(effectiveRate: number, boostMultiplier = 1.5): boolean {
  const boosted = effectiveRate >= 1.75 && boostMultiplier > 1;
  try {
    if (boosted) {
      const safeMult = Math.min(2.5, Math.max(1.0, boostMultiplier));
      document.cookie = `${BOOST_COOKIE_NAME}=${safeMult.toFixed(2)}; path=/; SameSite=Lax`;
    } else {
      document.cookie = `${BOOST_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
    }
  } catch {
    // Ignore environments without document.cookie
  }
  return boosted;
}
