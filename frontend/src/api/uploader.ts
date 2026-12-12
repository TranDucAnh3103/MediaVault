import { ApiError, OfflineError, api, apiCredentialsMode, resolveApiUrl } from './client';
import type { ErrorEnvelope, UploadCompleteResult, UploadSession } from './types';

export type UploadItemStatus = 'queued' | 'uploading' | 'paused' | 'finalizing' | 'completed' | 'error' | 'cancelled';

export interface UploadProgressSnapshot {
  sessionId?: string;
  offset: number;
  expectedSize: number;
  status: UploadItemStatus;
  errorMessage?: string;
  result?: UploadCompleteResult;
}

export class ResumableUploader {
  private readonly file: File;
  private readonly title: string;
  private readonly onUpdate: (snap: UploadProgressSnapshot) => void;

  private sessionId?: string;
  private chunkSize = 8 * 1024 * 1024;
  private offset = 0;
  private abortController: AbortController | null = null;
  private pauseRequested = false;

  constructor(file: File, title: string, onUpdate: (snap: UploadProgressSnapshot) => void) {
    this.file = file;
    this.title = title;
    this.onUpdate = onUpdate;
  }

  async startOrResume(): Promise<void> {
    this.pauseRequested = false;
    this.abortController = new AbortController();

    try {
      if (!this.sessionId) {
        const created = await api.createUpload({
          original_filename: this.file.name,
          title: this.title,
          mime_type: this.file.type || undefined,
          expected_size: this.file.size,
        });
        this.sessionId = created.id;
        this.offset = created.offset;
        this.chunkSize = created.chunk_size || this.chunkSize;
      } else {
        const existing = await api.getUpload(this.sessionId);
        this.offset = existing.offset;
        this.chunkSize = existing.chunk_size || this.chunkSize;
      }

      this.emit('uploading');

      while (this.offset < this.file.size) {
        if (this.pauseRequested) {
          this.emit('paused');
          return;
        }
        const end = Math.min(this.offset + this.chunkSize, this.file.size);
        const chunkBlob = this.file.slice(this.offset, end);
        await this.sendChunk(this.sessionId, this.offset, chunkBlob, this.abortController.signal);
        this.emit('uploading');
      }

      this.emit('finalizing');
      const result = await api.completeUpload(this.sessionId);
      this.onUpdate({
        sessionId: this.sessionId,
        offset: this.file.size,
        expectedSize: this.file.size,
        status: 'completed',
        result,
      });
    } catch (err) {
      if (this.pauseRequested || (err instanceof DOMException && err.name === 'AbortError')) {
        this.emit('paused');
        return;
      }
      const message =
        err instanceof OfflineError
          ? 'Mất kết nối mạng. Bạn có thể bấm Tiếp tục từ vị trí đã lưu khi có mạng lại.'
          : err instanceof ApiError
            ? err.message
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
    this.pauseRequested = true;
    this.abortController?.abort();
    if (this.sessionId) {
      await api.cancelUpload(this.sessionId);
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

  private emit(status: UploadItemStatus, errorMessage?: string): void {
    this.onUpdate({
      sessionId: this.sessionId,
      offset: this.offset,
      expectedSize: this.file.size,
      status,
      errorMessage,
    });
  }
}
