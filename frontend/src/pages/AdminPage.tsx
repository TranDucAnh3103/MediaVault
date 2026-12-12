import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { Button, LinearProgress, Paper, Table, TableBody, TableCell, TableHead, TableRow, TextField } from '@mui/material';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Film,
  FolderSync,
  HardDrive,
  Pause,
  Play,
  RefreshCw,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import { ApiError, OfflineError, api } from '../api/client';
import type { AdminJobsResponse, AdminStorageResponse, HistoryItem } from '../api/types';
import { TabPanelMotion } from '../components/PageMotion';
import { StatePanel } from '../components/StatePanel';
import { SPRING_SELECTION } from '../theme/motionTokens';
import { formatBytes, formatDuration } from '../utils/format';

type AdminTab = 'overview' | 'jobs' | 'history';

const ONE_GIB = 1024 * 1024 * 1024;
const PRESET_GIB = [50, 100, 150, 200];

export function AdminPage() {
  const [storage, setStorage] = useState<AdminStorageResponse | null>(null);
  const [jobsData, setJobsData] = useState<AdminJobsResponse | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [adminTab, setAdminTab] = useState<AdminTab>('overview');

  const [quotaInputGb, setQuotaInputGb] = useState('100');
  const [savingQuota, setSavingQuota] = useState(false);
  const [quotaFeedback, setQuotaFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, jb, hist] = await Promise.all([
        api.getAdminStorage(),
        api.getAdminJobs(),
        api.getHistory('', 20),
      ]);
      setStorage(st);
      if (st.quota_bytes > 0) {
        setQuotaInputGb(String(Math.round((st.quota_bytes / ONE_GIB) * 10) / 10));
      }
      setJobsData(jb);
      setHistory(hist.items || []);
    } catch (err) {
      if (err instanceof OfflineError) {
        setError({ offline: true, message: 'Không thể xem trạng thái hệ thống khi đang ngoại tuyến.' });
      } else if (err instanceof ApiError) {
        setError({ offline: false, message: err.message });
      } else {
        setError({ offline: false, message: 'Không thể tải thông số hệ thống.' });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function applyQuota(gb: number) {
    if (savingQuota || !Number.isFinite(gb) || gb < 1) {
      setQuotaFeedback({ ok: false, text: 'Hạn mức tối thiểu phải từ 1 GiB trở lên.' });
      return;
    }
    setSavingQuota(true);
    setQuotaFeedback(null);
    try {
      const updated = await api.updateStorageQuota(gb);
      setStorage(updated);
      setQuotaInputGb(String(Math.round((updated.quota_bytes / ONE_GIB) * 10) / 10));
      setQuotaFeedback({
        ok: true,
        text: `Đã cập nhật hạn mức vùng nhớ riêng MediaVault thành ${formatBytes(updated.quota_bytes)}.`,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setQuotaFeedback({ ok: false, text: err.message });
      } else {
        setQuotaFeedback({ ok: false, text: 'Không cập nhật được hạn mức vùng nhớ.' });
      }
    } finally {
      setSavingQuota(false);
    }
  }

  function handleQuotaSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = Number(quotaInputGb);
    void applyQuota(parsed);
  }

  const tabs: { id: AdminTab; label: string }[] = [
    { id: 'overview', label: 'Lưu trữ' },
    { id: 'jobs', label: `Tác vụ (${jobsData?.stats.queued ?? 0})` },
    { id: 'history', label: `Lịch sử (${history.length})` },
  ];

  const vaultPct =
    storage && storage.quota_bytes > 0
      ? Math.min(100, Math.round((storage.vault_used_bytes / storage.quota_bytes) * 100))
      : 0;
  const maxSafeGb = storage ? Math.floor(storage.max_safe_quota_bytes / ONE_GIB) : 0;

  return (
    <div>
      <header className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <span className="chip chip--pink" aria-hidden="true">
            <Settings size={20} />
          </span>
          <h1 className="page-title">Hệ thống & Vận hành</h1>
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <Button
            type="button"
            variant="contained"
            color="primary"
            onClick={async () => {
              const res = await api.triggerScan();
              setScanMsg(res.deduped ? 'Tác vụ quét thư viện đang chờ trong hàng đợi.' : `Đã đưa tác vụ quét vào hàng đợi (${res.job.id}).`);
              void load();
            }}
            startIcon={<FolderSync size={18} aria-hidden="true" />}
          >
            Quét thư viện
          </Button>
          <Button
            type="button"
            onClick={() => void load()}
            startIcon={<RefreshCw size={16} aria-hidden="true" />}
          >
            Làm mới
          </Button>
        </div>
      </header>

      {scanMsg && (
        <div className="inset" role="status" style={{ marginBottom: '20px', fontWeight: 600 }}>
          {scanMsg}
        </div>
      )}

      {loading && <StatePanel kind="loading" title="Đang tải thông số hệ thống" message="Đang kiểm tra ổ đĩa và hàng đợi tác vụ..." />}
      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi kiểm tra hệ thống'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}

      {!loading && !error && storage && jobsData && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div className="neu-tabs" role="tablist" aria-label="Danh mục hệ thống">
            {tabs.map((t) => {
              const selected = adminTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className="neu-tab"
                  onClick={() => setAdminTab(t.id)}
                >
                  {selected && (
                    <motion.span
                      layoutId="admin-tab-indicator"
                      className="neu-tab-pill"
                      transition={SPRING_SELECTION}
                    />
                  )}
                  {t.label}
                </button>
              );
            })}
          </div>

          <TabPanelMotion tabKey={adminTab}>
            {adminTab === 'overview' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                <Paper component="section" className="card" aria-labelledby="vault-quota-heading">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '14px' }}>
                    <span className="chip chip--sm" aria-hidden="true">
                      <ShieldCheck size={18} />
                    </span>
                    <div>
                      <h2 id="vault-quota-heading" className="section-title" style={{ margin: 0 }}>
                        Vùng nhớ riêng MediaVault (Giới hạn cứng bảo vệ dịch vụ khác)
                      </h2>
                      <p style={{ margin: '2px 0 0', fontSize: '0.86rem', color: 'var(--neu-text)' }}>
                        Mọi video tải lên, nhập Google Drive và remux đều bị chặn khi chạm hạn mức này, không lấn sang vùng nhớ ứng dụng khác trên Home Server.
                      </p>
                    </div>
                  </div>

                  {storage.quota_exceeded && (
                    <div className="state-panel error" style={{ marginBottom: '14px', padding: '12px' }} role="alert">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: 'var(--danger)', fontWeight: 600 }}>
                        <AlertTriangle size={16} aria-hidden="true" />
                        <span>Vùng nhớ riêng MediaVault đã đầy ({formatBytes(storage.vault_used_bytes)} / {formatBytes(storage.quota_bytes)}). Tăng hạn mức bên dưới hoặc xóa video cũ để tiếp tục tải lên.</span>
                      </span>
                    </div>
                  )}

                  <div className="inset" style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                      <strong className="tabular" style={{ color: 'var(--neu-heading)' }}>
                        Đã dùng: {formatBytes(storage.vault_used_bytes)} / {formatBytes(storage.quota_bytes)} ({vaultPct}%)
                      </strong>
                      <span className="tabular" style={{ color: 'var(--neu-text)', fontWeight: 600 }}>
                        Còn trống trong vùng riêng: {formatBytes(storage.vault_available_bytes)}
                      </span>
                    </div>
                    <LinearProgress variant="determinate" value={vaultPct} aria-label="Mức sử dụng vùng nhớ riêng" />
                    <div className="tabular" style={{ fontSize: '0.82rem', color: 'var(--neu-muted)' }}>
                      Thư viện video: {formatBytes(storage.vault_breakdown?.library_bytes ?? 0)} · Tạm tải lên: {formatBytes(storage.vault_breakdown?.staging_bytes ?? 0)} · Ảnh bìa: {formatBytes(storage.vault_breakdown?.thumbnails_bytes ?? 0)}
                    </div>
                  </div>

                  <form onSubmit={handleQuotaSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <span className="field-label">Chọn nhanh:</span>
                      {PRESET_GIB.map((gb) => (
                        <Button
                          key={gb}
                          type="button"
                          size="small"
                          disabled={savingQuota || (maxSafeGb > 0 && gb > maxSafeGb)}
                          onClick={() => void applyQuota(gb)}
                        >
                          {gb} GiB
                        </Button>
                      ))}
                    </div>

                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                      <div className="field" style={{ minWidth: '180px', flex: '0 1 220px' }}>
                        <label className="field-label" htmlFor="vault-quota-gb">
                          Hạn mức tùy chỉnh (GiB — tối đa an toàn {maxSafeGb} GiB)
                        </label>
                        <TextField
                          id="vault-quota-gb"
                          type="number"
                          size="small"
                          slotProps={{ htmlInput: { min: 1, max: Math.max(1, maxSafeGb), step: 1 } }}
                          value={quotaInputGb}
                          onChange={(e) => setQuotaInputGb(e.target.value)}
                          required
                        />
                      </div>
                      <Button
                        type="submit"
                        variant="contained"
                        color="primary"
                        size="small"
                        disabled={savingQuota}
                        startIcon={<CheckCircle2 size={15} aria-hidden="true" />}
                      >
                        {savingQuota ? 'Đang lưu...' : 'Lưu hạn mức'}
                      </Button>
                    </div>
                    <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--neu-muted)' }}>
                      Lưu ý: Khi giảm hạn mức xuống thấp hơn dung lượng đang có, video cũ vẫn được giữ nguyên, hệ thống chỉ tạm chặn tải thêm video mới.
                    </p>
                  </form>

                  {quotaFeedback && (
                    <div
                      className={quotaFeedback.ok ? 'inset' : 'state-panel error'}
                      role={quotaFeedback.ok ? 'status' : 'alert'}
                      style={{ marginTop: '12px', padding: '12px', color: quotaFeedback.ok ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}
                    >
                      {quotaFeedback.text}
                    </div>
                  )}
                </Paper>

                <Paper component="section" className="card" aria-labelledby="storage-heading">
                  <h2 id="storage-heading" className="section-title" style={{ marginBottom: '16px' }}>
                    Ổ đĩa máy chủ (Tham khảo) & Thống kê kho video
                  </h2>
                  {storage.low_space && (
                    <div className="state-panel error" style={{ marginBottom: '16px', padding: '14px' }} role="alert">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: 'var(--danger)', fontWeight: 600 }}>
                        <AlertTriangle size={16} aria-hidden="true" />
                        <span>Cảnh báo ổ đĩa máy chủ sắp đầy: dung lượng trống dưới mức dự phòng an toàn ({formatBytes(storage.reserve_bytes)}). Tạm khóa nhận tải lên mới.</span>
                      </span>
                    </div>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '16px' }}>
                    <div className="inset" style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                      <span className="chip chip--sm" aria-hidden="true">
                        <HardDrive size={16} />
                      </span>
                      <div>
                        <div className="field-label">Ổ đĩa vật lý trống / Tổng</div>
                        <div className="tabular" style={{ fontWeight: 600, color: 'var(--neu-heading)' }}>
                          {formatBytes(storage.available_bytes)} / {formatBytes(storage.total_bytes)}
                        </div>
                      </div>
                    </div>
                    <div className="inset" style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                      <span className="chip chip--sm chip--pink" aria-hidden="true">
                        <Film size={16} />
                      </span>
                      <div>
                        <div className="field-label">Video (Sẵn sàng / Tổng)</div>
                        <div className="tabular" style={{ fontWeight: 600, color: 'var(--neu-heading)' }}>
                          {storage.media.ready_media} / {storage.media.total_media}
                        </div>
                      </div>
                    </div>
                    <div className="inset" style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                      <span className="chip chip--sm" aria-hidden="true">
                        <FolderSync size={16} />
                      </span>
                      <div>
                        <div className="field-label">Tổng dung lượng / Ảnh bìa</div>
                        <div className="tabular" style={{ fontWeight: 600, color: 'var(--neu-heading)' }}>
                          {formatBytes(storage.media.total_media_bytes)} ({storage.media.ready_posters} ảnh bìa)
                        </div>
                      </div>
                    </div>
                    <div className="inset" style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                      <span className="chip chip--sm chip--pink" aria-hidden="true">
                        <Cpu size={16} />
                      </span>
                      <div>
                        <div className="field-label">Phân vùng Tạm / Thư viện</div>
                        <div style={{ fontWeight: 600, color: 'var(--neu-heading)' }}>
                          {storage.same_filesystem ? 'Cùng phân vùng (Đổi tên tức thì)' : 'Khác phân vùng'}
                        </div>
                      </div>
                    </div>
                  </div>
                </Paper>
              </div>
            )}

            {adminTab === 'jobs' && (
              <Paper component="section" className="card" aria-labelledby="jobs-heading">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '12px' }}>
                  <h2 id="jobs-heading" className="section-title">
                    Hàng đợi tác vụ nền ({jobsData.stats.paused ? 'Đang tạm dừng' : 'Đang hoạt động'})
                  </h2>
                  <Button
                    type="button"
                    size="small"
                    onClick={async () => {
                      if (jobsData.stats.paused) {
                        await api.resumeJobs();
                      } else {
                        await api.pauseJobs();
                      }
                      void load();
                    }}
                    startIcon={jobsData.stats.paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
                  >
                    {jobsData.stats.paused ? 'Tiếp tục hàng đợi' : 'Tạm dừng hàng đợi'}
                  </Button>
                </div>

                <p className="tabular" style={{ margin: '0 0 14px', color: 'var(--neu-text)', fontSize: '0.88rem' }}>
                  Đang chờ: {jobsData.stats.queued} / {jobsData.stats.max_pending} · Hoãn: {jobsData.stats.deferred} · Đang chạy: {jobsData.stats.running} · Lỗi: {jobsData.stats.failed}
                </p>

                {jobsData.items.length === 0 ? (
                  <p style={{ margin: 0, color: 'var(--neu-text)' }}>Chưa có tác vụ nền nào.</p>
                ) : (
                  <div className="data-table-wrap">
                    <Table size="small" aria-label="Danh sách tác vụ nền">
                      <TableHead>
                        <TableRow>
                          <TableCell>Loại tác vụ</TableCell>
                          <TableCell>Trạng thái</TableCell>
                          <TableCell>Số lần thử</TableCell>
                          <TableCell>Mã lỗi</TableCell>
                          <TableCell>Thao tác</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {jobsData.items.map((j) => (
                          <TableRow key={j.id}>
                            <TableCell className="mono">{j.job_type}</TableCell>
                            <TableCell>{j.status}</TableCell>
                            <TableCell className="tabular">
                              {j.attempts}/{j.max_attempts}
                            </TableCell>
                            <TableCell>{j.last_error_code || '—'}</TableCell>
                            <TableCell>
                              {j.status === 'failed' ? (
                                <Button
                                  type="button"
                                  size="small"
                                  onClick={async () => {
                                    await api.retryJob(j.id);
                                    void load();
                                  }}
                                >
                                  Thử lại
                                </Button>
                              ) : (
                                '—'
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Paper>
            )}

            {adminTab === 'history' && (
              <Paper component="section" className="card" aria-labelledby="history-heading">
                <h2 id="history-heading" className="section-title" style={{ marginBottom: '12px' }}>
                  Lịch sử xem gần đây
                </h2>
                {history.length === 0 ? (
                  <p style={{ margin: 0, color: 'var(--neu-text)' }}>Chưa có lịch sử xem nào.</p>
                ) : (
                  <div className="data-table-wrap">
                    <Table size="small" aria-label="Lịch sử xem video">
                      <TableHead>
                        <TableRow>
                          <TableCell>Video</TableCell>
                          <TableCell>Thời lượng đã xem</TableCell>
                          <TableCell>Thời điểm kết thúc</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {history.map((h) => (
                          <TableRow key={h.id}>
                            <TableCell>
                              <Link to={`/watch/${h.media_id}`}>{h.title}</Link>
                            </TableCell>
                            <TableCell className="tabular">{formatDuration(h.watched_ms)}</TableCell>
                            <TableCell className="tabular">{new Date(h.ended_at).toLocaleString('vi-VN')}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </Paper>
            )}
          </TabPanelMotion>
        </div>
      )}
    </div>
  );
}
