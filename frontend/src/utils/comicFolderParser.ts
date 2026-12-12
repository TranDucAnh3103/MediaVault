export interface ParsedComicFolder {
  id: string;
  title: string;
  sourceFolder: string;
  files: File[];
  totalBytes: number;
}

const IMAGE_EXT_RE = /\.(jpg|jpeg|png|webp|gif|avif)$/i;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

export function isAllowedImageFile(file: File): boolean {
  const name = file.name || '';
  if (!name || name.startsWith('.') || name.toLowerCase() === 'thumbs.db') {
    return false;
  }
  return IMAGE_EXT_RE.test(name);
}

export function groupComicFilesByFolder(
  files: FileList | File[],
  fallbackTitle?: string,
): ParsedComicFolder[] {
  const arr = Array.from(files).filter(isAllowedImageFile);
  if (arr.length === 0) return [];

  const defaultTitle = fallbackTitle?.trim() || 'Truyện mới';
  const groups = new Map<string, { title: string; sourceFolder: string; files: File[]; totalBytes: number }>();

  for (const file of arr) {
    const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).replace(/\\/g, '/');
    const segments = rel.split('/').filter(Boolean);

    let folderTitle = defaultTitle;
    let sourceFolder = defaultTitle;
    if (segments.length >= 2) {
      // Immediate parent folder of the image is the comic title (works for both 1-20/<comic>/1.jpg and <comic>/1.jpg)
      folderTitle = segments[segments.length - 2];
      sourceFolder = segments.slice(0, segments.length - 1).join('/');
    }

    const key = sourceFolder;
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = {
        title: folderTitle,
        sourceFolder,
        files: [],
        totalBytes: 0,
      };
      groups.set(key, bucket);
    }
    bucket.files.push(file);
    bucket.totalBytes += file.size || 0;
  }

  const result: ParsedComicFolder[] = [];
  let idx = 0;
  for (const bucket of groups.values()) {
    bucket.files.sort((a, b) => naturalCompare(a.name, b.name));
    result.push({
      id: `comic-batch-${idx++}-${bucket.title}`,
      title: bucket.title,
      sourceFolder: bucket.sourceFolder,
      files: bucket.files,
      totalBytes: bucket.totalBytes,
    });
  }

  result.sort((a, b) => naturalCompare(a.title, b.title));
  return result;
}
