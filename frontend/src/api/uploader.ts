import { ApiError, OfflineError, api, apiCredentialsMode, resolveApiUrl } from './client';
import type { ErrorEnvelope, UploadCompleteResult, UploadSession } from './types';
import { abortableDelay, retryWithBackoff, type RetryOptions } from '../utils/retry';

export type UploadItemStatus = 'queued' | 'uploading' | 'paused' | 'finalizing' | 'completed' | 'error' | 'cancelled';

export interface UploadProgressSnapshot {
  sessionId?: string;
  offset: number;
  expectedSize: number;
  status: UploadItemStatus;
  errorMessage?: string;
  retryAttempt?: number;
  result?: UploadCompleteResult;
}

export type ResumableUploaderOptions = Pick<RetryOptions, 'maxRetries' | 'baseDelayMs' | 'maxDelayMs'> & {
  initialSessionId?: string;
  initialOffset?: number;
};

export class ResumableUploader {
  private readonly file: File;
  private readonly title: string;
  private readonly onUpdate: (snap: UploadProgressSnapshot) => void;
  private readonly retryOptions: ResumableUploaderOptions;

  private sessionId?: string;
  private chunkSize = 4 * 1024 * 1024;
  private offset = 0;
  private abortController: AbortController | null = null;
  private pauseRequested = false;
  private cancelRequested = false;

  constructor(
    file: File,
    title: string,
    onUpdate: (snap: UploadProgressSnapshot) => void,
    options: ResumableUploaderOptions = {},
  ) {
    this.file = file;
    this.title = title;
    this.onUpdate = onUpdate;
    this.retryOptions = options;
    this.sessionId = options.initialSessionId;
    this.offset = options.initialOffset ?? 0;
  }

  private get shouldAbortRetry(): () => boolean {
    return () => this.cancelRequested || this.pauseRequested;
  }

  async startOrResume(): Promise<void> {
    this.pauseRequested = false;
    this.cancelRequested = false;
    this.abortController = new AbortController();

    try {
      const signal = this.abortController.signal;

      if (this.sessionId) {
        try {
          const existing = await retryWithBackoff(
            () => api.getUpload(this.sessionId!),
            {
              ...this.retryOptions,
              signal,
              shouldAbort: this.shouldAbortRetry,
            },
          );
          this.offset = existing.offset;
          this.chunkSize = existing.chunk_size || this.chunkSize;
        } catch (err) {
          if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
            this.sessionId = undefined;
            this.offset = 0;
          } else {
            throw err;
          }
        }
      }

      if (!this.sessionId) {
        const durationMs = await probeVideoDurationMs(this.file);
        const created = await retryWithBackoff(
          () =>
            api.createUpload({
              original_filename: this.file.name,
              title: this.title,
              mime_type: this.file.type || undefined,
              expected_size: this.file.size,
              ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
            }),
          {
            ...this.retryOptions,
            signal,
            shouldAbort: this.shouldAbortRetry,
            onRetry: (attempt) => {
              this.emit('uploading', undefined, attempt);
            },
          },
        );
        if (this.cancelRequested) {
          await api.cancelUpload(created.id).catch(() => {});
          this.sessionId = undefined;
          this.emit('cancelled');
          return;
        }
        this.sessionId = created.id;
        this.offset = created.offset;
        this.chunkSize = created.chunk_size || this.chunkSize;
      }

      if (this.cancelRequested) {
        this.emit('cancelled');
        return;
      }

      this.emit('uploading');

      while (this.offset < this.file.size) {
        if (this.cancelRequested) {
          this.emit('cancelled');
          return;
        }
        if (this.pauseRequested) {
          this.emit('paused');
          return;
        }
        const activeSessionId = this.sessionId!;
        await retryWithBackoff(
          async () => {
            if (this.offset >= this.file.size) {
              return;
            }
            const end = Math.min(this.offset + this.chunkSize, this.file.size);
            const chunkBlob = this.file.slice(this.offset, end);
            await this.sendChunk(activeSessionId, this.offset, chunkBlob, signal);
          },
          {
            ...this.retryOptions,
            signal,
            shouldAbort: this.shouldAbortRetry,
            onRetry: async (attempt) => {
              this.emit('uploading', undefined, attempt);
              try {
                const latest = await api.getUpload(activeSessionId);
                this.offset = latest.offset;
                if (latest.chunk_size) {
                  this.chunkSize = latest.chunk_size;
                }
              } catch {
                // Keep last confirmed offset if status probe also hit the transient drop.
              }
            },
          },
        );
        this.emit('uploading');
        if (this.offset < this.file.size && (this.retryOptions.baseDelayMs ?? 800) > 10) {
          await abortableDelay(40, signal);
        }
      }

      this.emit('finalizing');
      const result = await retryWithBackoff(
        () => api.completeUpload(this.sessionId!),
        {
          ...this.retryOptions,
          signal,
          shouldAbort: this.shouldAbortRetry,
          onRetry: (attempt) => {
            this.emit('finalizing', undefined, attempt);
          },
        },
      );
      this.onUpdate({
        sessionId: this.sessionId,
        offset: this.file.size,
        expectedSize: this.file.size,
        status: 'completed',
        result,
      });
    } catch (err) {
      if (this.cancelRequested) {
        this.emit('cancelled');
        return;
      }
      if (this.pauseRequested || (err instanceof DOMException && err.name === 'AbortError')) {
        this.emit('paused');
        return;
      }
      const message =
        err instanceof OfflineError
          ? 'Mất kết nối mạng. Bạn có thể bấm Tiếp tục từ vị trí đã lưu khi có mạng lại.'
          : err instanceof ApiError
            ? err.code === 'too_many_uploads'
              ? 'Đang có một video khác đang tải lên trên máy chủ. Hãy chờ hoàn tất hoặc hủy phiên cũ.'
              : err.message
            : err instanceof Error
              ? err.message
              : 'Tải lên thất bại';
      this.emit('error', message);
    } finally {
      this.abortController = null;
    }
  }

  pause(): void {
    this.pauseRequested = true;
    this.abortController?.abort();
  }

  async cancel(): Promise<void> {
    this.cancelRequested = true;
    this.pauseRequested = true;
    this.abortController?.abort();
    const sid = this.sessionId;
    this.sessionId = undefined;
    if (sid) {
      try {
        await api.cancelUpload(sid);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) {
          throw err;
        }
      }
    }
    this.emit('cancelled');
  }

  private async sendChunk(sessionId: string, sendOffset: number, chunk: Blob, signal: AbortSignal): Promise<void> {
    let res: Response;
    try {
      res = await fetch(resolveApiUrl(`/api/v1/uploads/${encodeURIComponent(sessionId)}`), {
        method: 'PATCH',
        credentials: apiCredentialsMode(),
        headers: {
          'Upload-Offset': String(sendOffset),
          'Content-Type': 'application/octet-stream',
        },
        body: chunk,
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      throw new OfflineError(err instanceof Error ? err.message : 'Network error during chunk upload');
    }

    if (res.status === 409) {
      const serverOffsetHeader = res.headers.get('Upload-Offset');
      if (serverOffsetHeader !== null && /^\d+$/.test(serverOffsetHeader)) {
        this.offset = Number(serverOffsetHeader);
        return;
      }
      const latest = await api.getUpload(sessionId);
      this.offset = latest.offset;
      return;
    }

    if (!res.ok) {
      let msg = `Chunk upload failed (${res.status})`;
      let code = 'upload_error';
      try {
        const env = (await res.json()) as ErrorEnvelope;
        if (env?.error) {
          msg = env.error.message;
          code = env.error.code;
        }
      } catch {
        // ignore JSON parse failure
      }
      throw new ApiError(res.status, code, msg);
    }

    const updated = (await res.json()) as UploadSession;
    this.offset = updated.offset;
  }

  private emit(status: UploadItemStatus, errorMessage?: string, retryAttempt?: number): void {
    this.onUpdate({
      sessionId: this.sessionId,
      offset: this.offset,
      expectedSize: this.file.size,
      status,
      errorMessage,
      retryAttempt,
    });
  }
}

async function probeVideoDurationMs(file: File): Promise<number | undefined> {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    file.size < 1024
  ) {
    return undefined;
  }
  return new Promise((resolve) => {
    let settled = false;
    let url = '';
    const video = document.createElement('video');
    video.preload = 'metadata';

    const finish = (val: number | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      resolve(val);
    };

    const timer = setTimeout(() => finish(undefined), 400);
    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 1000) : undefined;
      finish(dur);
    };
    video.onerror = () => finish(undefined);

    try {
      url = URL.createObjectURL(file);
      video.src = url;
    } catch {
      finish(undefined);
    }
  });
}
