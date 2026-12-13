import {
  groupComicFilesByFolder,
  isAllowedImageFile,
  type ParsedComicFolder,
} from '../../utils/comicFolderParser';

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v']);

export function isVideoFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('video/')) return true;
  const lower = file.name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  return dot >= 0 && VIDEO_EXTS.has(lower.slice(dot));
}

export interface ClassifiedVideoFile {
  file: File;
  orientation: 'landscape' | 'portrait';
  width?: number;
  height?: number;
}

export interface ClassifiedUploadBatch {
  videos: ClassifiedVideoFile[];
  shorts: ClassifiedVideoFile[];
  comics: ParsedComicFolder[];
  images: File[];
  ignoredCount: number;
}

function getRelativePath(file: File): string {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
}

export function classifyUploadFiles(rawFiles: File[]): ClassifiedUploadBatch {
  const videos: ClassifiedVideoFile[] = [];
  const shorts: ClassifiedVideoFile[] = [];
  const nestedImages: File[] = [];
  const looseImages: File[] = [];
  let ignoredCount = 0;

  for (const file of rawFiles) {
    if (isVideoFile(file)) {
      const lower = file.name.toLowerCase();
      const hintsPortrait = /(?:^|[\s._-])(short|shorts|9x16|vertical|reel|tiktok)(?:$|[\s._-])/.test(lower);
      if (hintsPortrait) {
        shorts.push({ file, orientation: 'portrait' });
      } else {
        videos.push({ file, orientation: 'landscape' });
      }
      continue;
    }

    if (isAllowedImageFile(file)) {
      const rel = getRelativePath(file).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const segments = rel.split('/').filter(Boolean);
      if (segments.length >= 2) {
        nestedImages.push(file);
      } else {
        looseImages.push(file);
      }
      continue;
    }

    ignoredCount += 1;
  }

  const comics = nestedImages.length > 0 ? groupComicFilesByFolder(nestedImages) : [];
  return {
    videos,
    shorts,
    comics,
    images: looseImages,
    ignoredCount,
  };
}

/**
 * Probes a local video File via hidden HTMLVideoElement metadata so portrait
 * videos (height > width) automatically move from `videos` to `shorts`.
 */
export async function probeVideoFileDimensions(
  file: File,
): Promise<{ width: number; height: number; orientation: 'landscape' | 'portrait' } | null> {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  return new Promise((resolve) => {
    let url = '';
    const video = document.createElement('video');
    let settled = false;
    const finish = (val: { width: number; height: number; orientation: 'landscape' | 'portrait' } | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      if (url) URL.revokeObjectURL(url);
      resolve(val);
    };

    const timer = window.setTimeout(() => finish(null), 2000);

    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      const w = video.videoWidth || 0;
      const h = video.videoHeight || 0;
      if (w > 0 && h > 0) {
        finish({ width: w, height: h, orientation: h > w ? 'portrait' : 'landscape' });
      } else {
        finish(null);
      }
    };
    video.onerror = () => finish(null);

    try {
      url = URL.createObjectURL(file);
      video.src = url;
    } catch {
      finish(null);
    }
  });
}

export function convertImagesToComicFolder(files: File[], title: string): ParsedComicFolder {
  const cleanTitle = title.trim() || `Truyện mới (${files.length} trang)`;
  const sorted = [...files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
  );
  return {
    id: `comic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    sourceFolder: cleanTitle,
    title: cleanTitle,
    files: sorted,
    totalBytes: sorted.reduce((sum, f) => sum + (f.size || 0), 0),
  };
}
