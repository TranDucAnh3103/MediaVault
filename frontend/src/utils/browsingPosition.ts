export function readBrowsingPosition(key: string): string {
  try {
    return localStorage.getItem('mediavault.position.' + key) || '';
  } catch {
    return '';
  }
}

export function saveBrowsingPosition(key: string, value: string) {
  try {
    localStorage.setItem('mediavault.position.' + key, value);
  } catch {
    // Browsing still works when storage is unavailable.
  }
}

export function positivePage(value: string | null): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}
