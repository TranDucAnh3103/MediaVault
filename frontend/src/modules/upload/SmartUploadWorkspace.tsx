import { useRef, useState } from 'react';
import { Button } from '@mui/material';
import { BookOpen, Film, FolderPlus, Image as ImageIcon, Layers, Smartphone, UploadCloud } from 'lucide-react';
import { useUploadQueue } from '../../context/UploadQueueContext';
import { formatBytes } from '../../utils/format';
import type { ParsedComicFolder } from '../../utils/comicFolderParser';
import {
  classifyUploadFiles,
  convertImagesToComicFolder,
  probeVideoFileDimensions,
  type ClassifiedVideoFile,
} from './smartClassifier';

export function SmartUploadWorkspace() {
  const { addFiles, addComicFolders, startComicQueue, enqueueImages } = useUploadQueue();

  const [classifiedVideos, setClassifiedVideos] = useState<ClassifiedVideoFile[]>([]);
  const [comics, setComics] = useState<ParsedComicFolder[]>([]);
  const [images, setImages] = useState<File[]>([]);
  const [ignoredCount, setIgnoredCount] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [pendingBatches, setPendingBatches] = useState(0);
  const classificationQueue = useRef(Promise.resolve());
  const selectedFiles = useRef(new Set<string>());

  const filesInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  function ingestSelectedFiles(fileList: FileList | File[]) {
    const arr = Array.from(fileList).filter((file) => {
      const key = JSON.stringify([file.webkitRelativePath || file.name, file.size, file.lastModified]);
      if (selectedFiles.current.has(key)) return false;
      selectedFiles.current.add(key);
      return true;
    });
    if (arr.length === 0) return;
    setStatusNotice(null);
    setPendingBatches((pending) => pending + 1);

    classificationQueue.current = classificationQueue.current.then(async () => {
      const batch = classifyUploadFiles(arr);
      const byFile = new Map(batch.shorts.map((item) => [item.file, item]));
      for (const video of batch.videos) {
        const dimensions = await probeVideoFileDimensions(video.file).catch(() => null);
        byFile.set(video.file, dimensions ? { ...video, ...dimensions } : video);
      }
      const orderedVideos = arr.flatMap((file) => byFile.get(file) ?? []);
      setClassifiedVideos((prev) => [...prev, ...orderedVideos]);
      setComics((prev) => [...prev, ...batch.comics]);
      setImages((prev) => [...prev, ...batch.images]);
      setIgnoredCount((prev) => prev + batch.ignoredCount);
    }).finally(() => setPendingBatches((pending) => pending - 1));
  }

  function handleQueueAll() {
    const videoFiles = classifiedVideos.map((video) => video.file);
    if (videoFiles.length > 0) {
      addFiles(videoFiles);
    }
    if (comics.length > 0) {
      for (const c of comics) {
        addComicFolders(c.files, c.title);
      }
      startComicQueue();
    }
    if (images.length > 0) {
      enqueueImages(images, { autoStart: true });
    }

    const totalQueued = videoFiles.length + comics.length + images.length;
    selectedFiles.current.clear();
    setClassifiedVideos([]);
    setComics([]);
    setImages([]);
    setIgnoredCount(0);
    if (totalQueued > 0) {
      setStatusNotice('Đã đẩy toàn bộ nhóm đã phân loại vào hàng đợi tải lên.');
    }
  }

  function handleMoveLooseImagesToComic() {
    if (images.length === 0) return;
    const folder = convertImagesToComicFolder(images, `Truyện gom (${images.length} trang)`);
    setComics((prev) => [...prev, folder]);
    setImages([]);
  }

  const videos = classifiedVideos.filter((video) => video.orientation === 'landscape');
  const shorts = classifiedVideos.filter((video) => video.orientation === 'portrait');
  const totalPendingGroups = classifiedVideos.length + comics.length + images.length;

  return (
    <div className="yt-page-stack" style={{ gap: '14px' }}>
      <div
        className={`yt-dropzone ${dragActive ? 'is-drag' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (e.dataTransfer.files?.length) {
            void ingestSelectedFiles(e.dataTransfer.files);
          }
        }}
        style={{
          padding: '22px',
          borderRadius: '16px',
          border: 'var(--border-ink)',
          background: dragActive ? 'var(--accent-soft)' : 'var(--bg-elevated)',
          boxShadow: 'var(--shadow-hard)',
          display: 'grid',
          gap: '12px',
          textAlign: 'center',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px' }}>
          <Layers size={20} style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <strong style={{ fontSize: '1.05rem' }}>Kéo thả mọi nội dung vào đây để tự phân loại</strong>
        </div>
        <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
          Nhận diện đồng thời Video 16:9, Short 9:16, Thư mục truyện tranh (kể cả thư mục mẹ chứa nhiều bộ con), và Ảnh lẻ / Nhiều ảnh.
        </p>

        <div style={{ display: 'flex', justifyContent: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <input
            ref={filesInputRef}
            type="file"
            multiple
            accept="video/*,image/*"
            aria-label="Chọn nhiều tệp đa phương tiện"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files) void ingestSelectedFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            multiple
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            aria-label="Chọn thư mục bất kỳ để phân loại"
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files) void ingestSelectedFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <Button variant="contained" startIcon={<UploadCloud size={16} />} onClick={() => filesInputRef.current?.click()}>
            Chọn Video / Ảnh
          </Button>
          <Button variant="outlined" startIcon={<FolderPlus size={16} />} onClick={() => folderInputRef.current?.click()}>
            Chọn Thư mục (Truyện / Video / Ảnh)
          </Button>
        </div>
      </div>

      {pendingBatches > 0 && <p role="status">Đang phân loại {pendingBatches} lượt chọn tệp…</p>}

      {statusNotice && (
        <div role="status" className="yt-chip is-active" style={{ justifySelf: 'start' }}>
          {statusNotice}
        </div>
      )}

      {totalPendingGroups > 0 && (
        <section className="yt-admin-card" style={{ display: 'grid', gap: '14px' }}>
          <div className="mv-card-header" style={{ alignItems: 'center' }}>
            <strong>Phân loại tự động sẵn sàng tải lên</strong>
            <div className="mv-card-actions">
              {images.length >= 2 && (
                <button type="button" className="yt-chip" onClick={handleMoveLooseImagesToComic}>
                  Gộp {images.length} ảnh thành 1 bộ truyện
                </button>
              )}
              <Button variant="contained" onClick={handleQueueAll} disabled={pendingBatches > 0}>
                Bắt đầu tải tất cả ({videos.length + shorts.length} video · {comics.length} truyện · {images.length} ảnh)
              </Button>
            </div>
          </div>

          <div style={{ display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
            <div className="yt-subpanel">
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontWeight: 800 }}>
                <Film size={15} /> <span>Video 16:9 ({videos.length})</span>
              </div>
              {videos.map((v, i) => (
                <div key={`${v.file.name}-${i}`} style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  • {v.file.name} ({formatBytes(v.file.size)})
                </div>
              ))}
            </div>

            <div className="yt-subpanel">
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontWeight: 800 }}>
                <Smartphone size={15} /> <span>Shorts 9:16 ({shorts.length})</span>
              </div>
              {shorts.map((s, i) => (
                <div key={`${s.file.name}-${i}`} style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  • {s.file.name} ({formatBytes(s.file.size)})
                </div>
              ))}
            </div>

            <div className="yt-subpanel">
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontWeight: 800 }}>
                <BookOpen size={15} /> <span>Truyện tranh ({comics.length} bộ)</span>
              </div>
              {comics.map((c, i) => (
                <div key={`${c.title}-${i}`} style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  • {c.title} ({c.files.length} trang · {formatBytes(c.totalBytes)})
                </div>
              ))}
            </div>

            <div className="yt-subpanel">
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontWeight: 800 }}>
                <ImageIcon size={15} /> <span>Hình ảnh lẻ ({images.length})</span>
              </div>
              {images.slice(0, 6).map((img, i) => (
                <div key={`${img.name}-${i}`} style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  • {img.name} ({formatBytes(img.size)})
                </div>
              ))}
              {images.length > 6 && (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  +{images.length - 6} ảnh khác...
                </div>
              )}
            </div>
          </div>

        </section>
      )}
      {ignoredCount > 0 && (
        <p role="status" style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
          Đã bỏ qua {ignoredCount} tệp hệ thống / không phải đa phương tiện.
        </p>
      )}
    </div>
  );
}
