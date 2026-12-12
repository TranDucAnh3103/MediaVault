export function isPortraitMedia(item: { width?: number; height?: number }): boolean {
  return Boolean(item.width && item.height && item.height > item.width);
}

export function formatResolutionLabel(width?: number, height?: number): string {
  if (!width || !height || width <= 0 || height <= 0) {
    return '';
  }
  const shortSide = Math.min(width, height);
  const longSide = Math.max(width, height);
  if (shortSide >= 2160 || longSide >= 3840) return '4K';
  if (shortSide >= 1440) return '1440p';
  if (shortSide >= 1080) return '1080p';
  if (shortSide >= 720) return '720p';
  if (shortSide >= 480) return '480p';
  if (shortSide >= 360) return '360p';
  return `${width}×${height}`;
}

export function formatCompactDate(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / 86_400_000);
  if (diffDays === 0) return 'Hôm nay';
  if (diffDays === 1) return 'Hôm qua';
  if (diffDays > 1 && diffDays < 7) return `${diffDays} ngày trước`;
  return date.toLocaleDateString('vi-VN');
}

export const SORT_OPTIONS = [
  { value: 'newest', label: 'Mới nhất' },
  { value: 'oldest', label: 'Cũ nhất' },
  { value: 'title_asc', label: 'Tên A–Z' },
  { value: 'title_desc', label: 'Tên Z–A' },
  { value: 'duration_desc', label: 'Dài nhất' },
  { value: 'duration_asc', label: 'Ngắn nhất' },
  { value: 'size_desc', label: 'Dung lượng lớn nhất' },
  { value: 'size_asc', label: 'Dung lượng nhỏ nhất' },
] as const;
