import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  Button,
  LinearProgress,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
} from '@mui/material';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FolderSync,
  HardDrive,
  Pause,
  Play,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { Switch } from '@mui/material';
import { ApiError, OfflineError, api } from '../api/client';
import type {
  AdminJobsResponse,
  AdminStorageResponse,
  HistoryPage,
  RuntimeSettings,
  SettingsOptions,
} from '../api/types';
import { AdminOverviewSkeleton, TabPanelMotion } from '../components/PageMotion';
import { PaginationBar } from '../components/PaginationBar';
import { StatePanel } from '../components/StatePanel';
import { useClientSettings } from '../context/SettingsContext';
import { XSyncPanel } from '../modules/upload/XSyncPanel';
import { SPRING_SELECTION } from '../theme/motionTokens';
import { formatBytes, formatDuration } from '../utils/format';
import { formatCompactDate } from '../utils/mediaAspect';

type AdminTab = 'overview' | 'jobs' | 'history' | 'settings' | 'x';

const ONE_GIB = 1024 * 1024 * 1024;
const PRESET_GIB = [50, 100, 150, 200];

const JOB_TYPE_LABELS: Record<string, string> = {
  probe_metadata: 'Đọc thông số video',
  generate_thumbnail: 'Tạo ảnh bìa',
  remux: 'Chuyển đổi MP4',
  scan: 'Quét thư viện',
};

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: 'Đang chờ',
  running: 'Đang chạy',
  completed: 'Hoàn tất',
  completed_with_errors: 'Hoàn tất (có lỗi)',
  failed: 'Lỗi',
  cancelled: 'Đã hủy',
};

const X_JOB_SOURCE_LABELS: Record<string, string> = {
  catalog_download: 'Tải media từ X về máy chủ',
  import: 'Nhập media từ X',
  scan_both: 'Quét Bookmarks & Likes trên X',
  scan_bookmarks: 'Quét Bookmarks trên X',
  scan_likes: 'Quét Likes trên X',
};

export function AdminPage() {
  const { refreshSettings } = useClientSettings();
  const [storage, setStorage] = useState<AdminStorageResponse | null>(null);
  const [jobsData, setJobsData] = useState<AdminJobsResponse | null>(null);
  const [historyData, setHistoryData] = useState<HistoryPage | null>(null);
  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeSettings | null>(null);
  const [settingsOptions, setSettingsOptions] = useState<SettingsOptions | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [regenBusy, setRegenBusy] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ offline: boolean; message: string } | null>(null);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [adminTab, setAdminTab] = useState<AdminTab>('overview');

  const [jobsPage, setJobsPage] = useState(1);
  const [jobsLimit, setJobsLimit] = useState(10);
  const [jobsStatus, setJobsStatus] = useState('');
  const [clearingJobs, setClearingJobs] = useState(false);

  const [historyPage, setHistoryPage] = useState(1);
  const [historyLimit, setHistoryLimit] = useState(10);

  const [quotaInputGb, setQuotaInputGb] = useState('100');
  const [savingQuota, setSavingQuota] = useState(false);
  const [quotaFeedback, setQuotaFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, jb, hist] = await Promise.all([
        api.getAdminStorage(),
        api.getAdminJobs(jobsPage, jobsLimit, jobsStatus),
        api.getHistoryPage(historyPage, historyLimit),
      ]);
      setStorage(st);
      if (st.quota_bytes > 0) {
        setQuotaInputGb(String(Math.round((st.quota_bytes / ONE_GIB) * 10) / 10));
      }
      setJobsData(jb);
      setHistoryData(hist);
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
  }, [jobsPage, jobsLimit, jobsStatus, historyPage, historyLimit]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshJobsSilent = useCallback(async () => {
    try {
      const jb = await api.getAdminJobs(jobsPage, jobsLimit, jobsStatus);
      setJobsData(jb);
    } catch {
      // Ignore silent polling errors
    }
  }, [jobsPage, jobsLimit, jobsStatus]);

  useEffect(() => {
    if (adminTab !== 'jobs' || !jobsData) return;
    const hasActiveCore = jobsData.stats.queued > 0 || jobsData.stats.running > 0;
    const hasActiveX =
      (jobsData.x_stats?.queued ?? 0) + (jobsData.x_stats?.running ?? 0) > 0 ||
      Boolean(jobsData.x_jobs?.some((j) => j.status === 'queued' || j.status === 'running'));
    if (!hasActiveCore && !hasActiveX) return;
    const timer = window.setInterval(() => {
      void refreshJobsSilent();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [adminTab, jobsData, refreshJobsSilent]);

  async function applyQuota(gb: number) {
    if (savingQuota || !Number.isFinite(gb) || gb < 1) {
      setQuotaFeedback({ ok: false, text: 'Hạn mức tối thiểu phải từ 1 GiB trở lên.' });
      return;
    }
    if (storage && Math.round(gb * ONE_GIB) < storage.vault_used_bytes) {
      setQuotaFeedback({
        ok: false,
        text: `Hạn mức không được thấp hơn dung lượng đang sử dụng thực tế (${formatBytes(storage.vault_used_bytes)}). Hãy xóa bớt video trước khi giảm hạn mức.`,
      });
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

  const loadSettings = useCallback(async () => {
    try {
      const res = await api.getAdminSettings();
      setRuntimeSettings(res.settings);
      setSettingsOptions(res.options);
    } catch {
      // Ignore if backend settings endpoint is unavailable in legacy mocks
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!runtimeSettings) return;
    setSavingSettings(true);
    setSettingsMsg(null);
    try {
      const res = await api.updateAdminSettings(runtimeSettings);
      setRuntimeSettings(res.settings);
      if (res.options && Object.keys(res.options).length > 0) {
        setSettingsOptions(res.options);
      }
      await refreshSettings();
      setSettingsMsg('Đã lưu và áp dụng cài đặt hệ thống.');
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : 'Không thể lưu cài đặt.');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleRegenerateThumbnails() {
    setRegenBusy(true);
    setSettingsMsg(null);
    try {
      const res = await api.regenerateThumbnails();
      setSettingsMsg(`Đã xóa cache ảnh bìa (${res.cleared_caches.join(', ')}) và xếp hàng tạo lại ${res.queued_videos} video.`);
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : 'Không thể tạo lại ảnh thu nhỏ.');
    } finally {
      setRegenBusy(false);
    }
  }

  const xJobsList = jobsData?.x_jobs ?? [];
  const totalJobsBadge =
    (jobsData?.total_items ?? jobsData?.items.length ?? 0) +
    (jobsData?.x_stats?.total ?? xJobsList.length);

  const tabs: { id: AdminTab; label: string }[] = [
    { id: 'overview', label: 'Lưu trữ' },
    { id: 'settings', label: 'Cài đặt' },
    { id: 'x', label: 'Tích hợp X' },
    { id: 'jobs', label: `Tác vụ (${totalJobsBadge})` },
    { id: 'history', label: `Lịch sử (${historyData?.total_items ?? historyData?.items.length ?? 0})` },
  ];

  const vaultPct =
    storage && storage.quota_bytes > 0
      ? Math.min(100, Math.round((storage.vault_used_bytes / storage.quota_bytes) * 100))
      : 0;
  const maxSafeGb = storage ? Math.floor(storage.max_safe_quota_bytes / ONE_GIB) : 0;
  const minSafeGb = storage
    ? Math.max(1, Math.ceil((storage.vault_used_bytes / ONE_GIB) * 10) / 10)
    : 1;

  const historyItems = historyData?.items || [];
  const tablistRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const active = tablistRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
  }, [adminTab]);

  return (
    <div className="yt-page-stack">
      <header className="yt-page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <Settings size={24} aria-hidden="true" />
          <h1 className="yt-page-title">Hệ thống & Vận hành</h1>
        </div>
        <div className="yt-page-header-actions">
          <Button
            type="button"
            variant="contained"
            color="primary"
            size="small"
            onClick={async () => {
              const res = await api.triggerScan();
              setScanMsg(
                res.deduped
                  ? 'Tác vụ quét thư viện đang chờ trong hàng đợi.'
                  : `Đã đưa tác vụ quét vào hàng đợi (${res.job.id}). Hệ thống sẽ tự làm sạch tệp đã xóa và cập nhật kho.`,
              );
              void load();
            }}
            startIcon={<FolderSync size={16} aria-hidden="true" />}
          >
            Quét thư viện
          </Button>
          <Button
            type="button"
            size="small"
            onClick={() => void load()}
            startIcon={<RefreshCw size={15} aria-hidden="true" />}
          >
            Làm mới
          </Button>
        </div>
      </header>

      {scanMsg && (
        <div className="yt-subpanel" role="status" style={{ marginBottom: '16px', fontWeight: 600 }}>
          {scanMsg}
        </div>
      )}

      {loading && <AdminOverviewSkeleton />}
      {!loading && error && (
        <StatePanel
          kind={error.offline ? 'offline' : 'error'}
          title={error.offline ? 'Ngoại tuyến' : 'Lỗi kiểm tra hệ thống'}
          message={error.message}
          onRetry={() => void load()}
        />
      )}

      {!loading && !error && storage && jobsData && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div ref={tablistRef} className="yt-tabs" role="tablist" aria-label="Danh mục hệ thống">
            {tabs.map((t) => {
              const selected = adminTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className="yt-tab"
                  onClick={() => setAdminTab(t.id)}
                >
                  {t.label}
                  {selected && (
                    <motion.span
                      layoutId="admin-tab-indicator"
                      className="yt-tab-underline"
                      transition={SPRING_SELECTION}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <TabPanelMotion tabKey={adminTab}>
            {adminTab === 'overview' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                <section className="yt-panel" aria-labelledby="vault-quota-heading">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                    <ShieldCheck size={20} aria-hidden="true" />
                    <div>
                      <h2 id="vault-quota-heading" className="yt-section-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                        Vùng nhớ riêng MediaVault
                      </h2>
                      <p style={{ margin: '2px 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                        Giới hạn cứng bảo vệ dung lượng ứng dụng khác trên Home Server.
                      </p>
                    </div>
                  </div>

                  {storage.quota_exceeded && (
                    <div className="state-panel error" style={{ marginBottom: '12px', padding: '12px' }} role="alert">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: 'var(--danger)', fontWeight: 600 }}>
                        <AlertTriangle size={16} aria-hidden="true" />
                        <span>
                          Vùng nhớ riêng MediaVault đã đầy ({formatBytes(storage.vault_used_bytes)} / {formatBytes(storage.quota_bytes)}). Tăng hạn mức bên dưới hoặc xóa video cũ để tiếp tục tải lên.
                        </span>
                      </span>
                    </div>
                  )}

                  <div className="yt-subpanel" style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                      <strong className="tabular">
                        Đã dùng: {formatBytes(storage.vault_used_bytes)} / {formatBytes(storage.quota_bytes)} ({vaultPct}%)
                      </strong>
                      <span className="tabular" style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                        Còn trống trong vùng riêng: {formatBytes(storage.vault_available_bytes)}
                      </span>
                    </div>
                    <LinearProgress variant="determinate" value={vaultPct} aria-label="Mức sử dụng vùng nhớ riêng" />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                      <span className="tabular" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                        Thư viện video: {formatBytes(storage.vault_breakdown?.library_bytes ?? 0)} · Truyện: {formatBytes(storage.vault_breakdown?.comics_bytes ?? 0)}{storage.comics ? ` (${storage.comics.total_comics} bộ / ${storage.comics.total_pages} trang)` : ''} · Hình ảnh: {formatBytes(storage.vault_breakdown?.images_bytes ?? 0)}{storage.images ? ` (${storage.images.total_images} ảnh)` : ''} · Tạm tải lên: {formatBytes(storage.vault_breakdown?.staging_bytes ?? 0)} · Ảnh bìa: {formatBytes(storage.vault_breakdown?.thumbnails_bytes ?? 0)}
                      </span>
                      <div className="yt-page-header-actions">
                        <Button component={Link} to="/manage?tab=videos" size="small">
                          Quản lý video
                        </Button>
                        <Button component={Link} to="/manage?tab=comics" size="small">
                          Quản lý truyện
                        </Button>
                      </div>
                    </div>
                  </div>

                  <form onSubmit={handleQuotaSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <span className="field-label">Chọn nhanh:</span>
                      {PRESET_GIB.map((gb) => {
                        const belowUsed = gb * ONE_GIB < storage.vault_used_bytes;
                        const aboveDisk = maxSafeGb > 0 && gb > maxSafeGb;
                        return (
                          <Button
                            key={gb}
                            type="button"
                            size="small"
                            disabled={savingQuota || belowUsed || aboveDisk}
                            onClick={() => void applyQuota(gb)}
                          >
                            {gb} GiB
                          </Button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                      <div className="field" style={{ minWidth: '210px', flex: '0 1 260px' }}>
                        <label className="field-label" htmlFor="vault-quota-gb">
                          Hạn mức tùy chỉnh (GiB — từ {minSafeGb} đến {maxSafeGb} GiB)
                        </label>
                        <TextField
                          id="vault-quota-gb"
                          type="number"
                          size="small"
                          slotProps={{ htmlInput: { min: minSafeGb, max: Math.max(1, maxSafeGb), step: 'any' } }}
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
                    <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      Lưu ý: Hạn mức tối thiểu không thể thấp hơn dung lượng đang sử dụng thực tế ({formatBytes(storage.vault_used_bytes)}).
                    </p>
                  </form>

                  {quotaFeedback && (
                    <div
                      className={quotaFeedback.ok ? 'yt-subpanel' : 'state-panel error'}
                      role={quotaFeedback.ok ? 'status' : 'alert'}
                      style={{ marginTop: '12px', padding: '12px', color: quotaFeedback.ok ? 'var(--success)' : 'var(--danger)', fontWeight: 600 }}
                    >
                      {quotaFeedback.text}
                    </div>
                  )}
                </section>

                <section className="yt-panel" aria-labelledby="storage-heading">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
                    <h2 id="storage-heading" className="yt-section-title" style={{ margin: 0, fontSize: '1.05rem' }}>
                      <HardDrive size={18} aria-hidden="true" />
                      <span>Ổ đĩa máy chủ & Thống kê kho video</span>
                    </h2>
                    <Button
                      component={Link}
                      to="/manage"
                      size="small"
                      endIcon={<ArrowUpRight size={15} aria-hidden="true" />}
                    >
                      Quản lý toàn bộ kho
                    </Button>
                  </div>

                  {storage.low_space && (
                    <div className="state-panel error" style={{ marginBottom: '14px', padding: '12px' }} role="alert">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', color: 'var(--danger)', fontWeight: 600 }}>
                        <AlertTriangle size={16} aria-hidden="true" />
                        <span>Cảnh báo ổ đĩa máy chủ sắp đầy: dung lượng trống dưới mức dự phòng an toàn ({formatBytes(storage.reserve_bytes)}).</span>
                      </span>
                    </div>
                  )}

                  <div className="yt-stat-grid">
                    <div className="yt-subpanel">
                      <div className="field-label">Ổ đĩa vật lý trống / Tổng</div>
                      <div className="tabular" style={{ fontWeight: 700, marginTop: '4px' }}>
                        {formatBytes(storage.available_bytes)} / {formatBytes(storage.total_bytes)}
                      </div>
                    </div>

                    <Link
                      to="/manage?tab=videos"
                      className="yt-subpanel"
                      aria-label="Mở trang quản lý toàn bộ video"
                      style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}
                    >
                      <div className="field-label">Video (Sẵn sàng / Tổng)</div>
                      <div className="tabular" style={{ fontWeight: 700, marginTop: '4px' }}>
                        {storage.media.ready_media} / {storage.media.total_media}
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--link-color)', fontWeight: 600, marginTop: '4px' }}>
                        Quản lý &amp; xóa video →
                      </div>
                    </Link>

                    <Link
                      to="/manage?tab=comics"
                      className="yt-subpanel"
                      aria-label="Mở trang quản lý truyện"
                      style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}
                    >
                      <div className="field-label">Truyện (Bộ / Trang)</div>
                      <div className="tabular" style={{ fontWeight: 700, marginTop: '4px' }}>
                        {storage.comics?.total_comics ?? 0} bộ ({storage.comics?.total_pages ?? 0} trang)
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--link-color)', fontWeight: 600, marginTop: '4px' }}>
                        Quản lý truyện →
                      </div>
                    </Link>

                    <div className="yt-subpanel">
                      <div className="field-label">Phân vùng Tạm / Thư viện</div>
                      <div style={{ fontWeight: 700, marginTop: '4px' }}>
                        {storage.same_filesystem ? 'Cùng phân vùng (Đổi tên tức thì)' : 'Khác phân vùng'}
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {adminTab === 'jobs' && (
              <section className="yt-panel" aria-labelledby="jobs-heading">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '12px' }}>
                  <h2 id="jobs-heading" className="yt-section-title" style={{ margin: 0 }}>
                    Hàng đợi tác vụ nền ({jobsData.stats.paused ? 'Đang tạm dừng' : 'Đang hoạt động'})
                  </h2>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <select
                      className="yt-select"
                      aria-label="Lọc trạng thái tác vụ"
                      value={jobsStatus}
                      onChange={(e) => {
                        setJobsStatus(e.target.value);
                        setJobsPage(1);
                      }}
                    >
                      <option value="">Tất cả trạng thái</option>
                      <option value="queued">Đang chờ</option>
                      <option value="running">Đang chạy</option>
                      <option value="failed">Lỗi ({jobsData.stats.failed})</option>
                      <option value="completed">Hoàn tất</option>
                    </select>

                    <Button
                      type="button"
                      size="small"
                      disabled={clearingJobs}
                      onClick={async () => {
                        setClearingJobs(true);
                        try {
                          await api.clearAdminJobs();
                          setJobsPage(1);
                          await load();
                        } finally {
                          setClearingJobs(false);
                        }
                      }}
                      startIcon={<Trash2 size={14} aria-hidden="true" />}
                    >
                      Dọn tác vụ lỗi & đã xong
                    </Button>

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
                </div>

                <p className="tabular" style={{ margin: '0 0 14px', color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
                  Hệ thống — Đang chờ: {jobsData.stats.queued} / {jobsData.stats.max_pending} · Hoãn: {jobsData.stats.deferred} · Đang chạy: {jobsData.stats.running} · Lỗi: {jobsData.stats.failed}
                  {(jobsData.x_stats?.total ?? xJobsList.length) > 0 && (
                    <>
                      {' · '}Tải X — Đang chạy: {jobsData.x_stats?.running ?? 0} · Đang chờ: {jobsData.x_stats?.queued ?? 0} · Lỗi: {jobsData.x_stats?.failed ?? 0}
                    </>
                  )}
                </p>

                {xJobsList.length > 0 && (
                  <div style={{ display: 'grid', gap: '10px', marginBottom: '18px' }}>
                    <h3 style={{ margin: 0, fontSize: '0.95rem' }}>
                      Hàng đợi tải từ X ({jobsData.x_stats?.total ?? xJobsList.length})
                    </h3>
                    <div className="mv-queue-list">
                      {xJobsList.map((xj) => {
                        const done = xj.imported_items + xj.skipped_items + xj.failed_items;
                        const total = xj.total_items;
                        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
                        const isActive = xj.status === 'queued' || xj.status === 'running';
                        return (
                          <article key={xj.id} className="mv-queue-card">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: '0.9rem' }}>
                                {X_JOB_SOURCE_LABELS[xj.source] || xj.source}
                              </strong>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span className={`mv-status-badge is-${xj.status}`}>
                                  {JOB_STATUS_LABELS[xj.status] || xj.status}
                                </span>
                                {isActive && (
                                  <button
                                    type="button"
                                    className="yt-chip"
                                    onClick={async () => {
                                      await api.cancelXJob(xj.id);
                                      void refreshJobsSilent();
                                    }}
                                  >
                                    Hủy
                                  </button>
                                )}
                              </div>
                            </div>

                            {isActive && (
                              <LinearProgress
                                variant={total > 0 ? 'determinate' : 'indeterminate'}
                                value={pct}
                                aria-label="Tiến độ tác vụ tải X"
                              />
                            )}

                            <div className="tabular" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                              {total > 0 ? `${done}/${total} mục` : 'Đang chuẩn bị'}
                              {total > 0 && isActive ? ` (${pct}%)` : ''}
                              {' · '}+{xj.imported_items} đã tải · {xj.skipped_items} bỏ qua · {xj.failed_items} lỗi
                              {xj.current_item ? ` · ${xj.current_item}` : ''}
                              {xj.error_message ? ` — ${xj.error_message}` : ''}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                )}

                {jobsData.items.length === 0 && xJobsList.length === 0 ? (
                  <p style={{ margin: 0, color: 'var(--text-secondary)' }}>Không có tác vụ nào phù hợp.</p>
                ) : jobsData.items.length === 0 ? null : (
                  <>
                    <div className="data-table-wrap yt-desktop-table">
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
                              <TableCell title={j.job_type}>{JOB_TYPE_LABELS[j.job_type] || j.job_type}</TableCell>
                              <TableCell>
                                <span className={`mv-status-badge is-${j.status}`}>
                                  {JOB_STATUS_LABELS[j.status] || j.status}
                                </span>
                              </TableCell>
                              <TableCell className="tabular">
                                {j.attempts}/{j.max_attempts}
                              </TableCell>
                              <TableCell title={j.error_message || undefined}>
                                {j.last_error_code || '—'}
                              </TableCell>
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

                    <div className="yt-mobile-cards" aria-label="Danh sách tác vụ nền (di động)">
                      {jobsData.items.map((j) => (
                        <article key={j.id} className="yt-subpanel yt-flex-row yt-flex-between">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>{JOB_TYPE_LABELS[j.job_type] || j.job_type}</div>
                            <div className="yt-muted tabular" style={{ fontSize: '0.8rem', marginTop: 2 }}>
                              {JOB_STATUS_LABELS[j.status] || j.status} · Thử {j.attempts}/{j.max_attempts}
                              {j.last_error_code ? ` · ${j.last_error_code}` : ''}
                            </div>
                          </div>
                          {j.status === 'failed' && (
                            <Button
                              type="button"
                              size="small"
                              variant="contained"
                              onClick={async () => {
                                await api.retryJob(j.id);
                                void load();
                              }}
                            >
                              Thử lại
                            </Button>
                          )}
                        </article>
                      ))}
                    </div>
                  </>
                )}

                <PaginationBar
                  page={jobsData.page ?? jobsPage}
                  totalPages={jobsData.total_pages ?? 1}
                  totalItems={jobsData.total_items ?? jobsData.items.length}
                  limit={jobsData.limit ?? jobsLimit}
                  pageSizeOptions={[10, 20, 50]}
                  itemLabel="tác vụ"
                  onPageChange={(next) => setJobsPage(next)}
                  onLimitChange={(nextLim) => {
                    setJobsLimit(nextLim);
                    setJobsPage(1);
                  }}
                />
              </section>
            )}

            {adminTab === 'history' && (
              <section className="yt-panel" aria-labelledby="history-heading">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                  <h2 id="history-heading" className="yt-section-title" style={{ margin: 0 }}>
                    Lịch sử xem gần đây
                  </h2>
                  <Link to="/history" className="yt-chip">
                    Mở trang Lịch sử
                  </Link>
                </div>

                {historyItems.length === 0 ? (
                  <p style={{ margin: 0, color: 'var(--text-secondary)' }}>Chưa có lịch sử xem nào.</p>
                ) : (
                  <>
                    <div className="data-table-wrap yt-desktop-table">
                      <Table size="small" aria-label="Lịch sử xem video">
                        <TableHead>
                          <TableRow>
                            <TableCell>Video</TableCell>
                            <TableCell>Thời lượng đã xem</TableCell>
                            <TableCell>Thời điểm kết thúc</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {historyItems.map((h) => (
                            <TableRow key={h.id}>
                              <TableCell>
                                <Link to={`/watch/${h.media_id}`} style={{ color: 'var(--link-color)' }}>
                                  {h.title}
                                </Link>
                              </TableCell>
                              <TableCell className="tabular">{formatDuration(h.watched_ms)}</TableCell>
                              <TableCell className="tabular">{new Date(h.ended_at).toLocaleString('vi-VN')}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>

                    <div className="yt-mobile-cards" aria-label="Lịch sử xem gần đây (di động)">
                      {historyItems.map((h) => (
                        <Link
                          key={h.id}
                          to={`/watch/${h.media_id}`}
                          className="yt-subpanel"
                          style={{ display: 'block', textDecoration: 'none', color: 'inherit' }}
                        >
                          <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>{h.title}</div>
                          <div className="yt-muted tabular" style={{ fontSize: '0.8rem', marginTop: 4 }}>
                            Đã xem {formatDuration(h.watched_ms)} · {formatCompactDate(h.ended_at)}{' '}
                            {new Date(h.ended_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
                          </div>
                        </Link>
                      ))}
                    </div>
                  </>
                )}

                <PaginationBar
                  page={historyData?.page ?? historyPage}
                  totalPages={historyData?.total_pages ?? 1}
                  totalItems={historyData?.total_items ?? historyItems.length}
                  limit={historyData?.limit ?? historyLimit}
                  pageSizeOptions={[10, 20, 50]}
                  itemLabel="lượt xem"
                  onPageChange={(next) => setHistoryPage(next)}
                  onLimitChange={(nextLim) => {
                    setHistoryLimit(nextLim);
                    setHistoryPage(1);
                  }}
                />
              </section>
            )}

            {adminTab === 'settings' && (
              <section className="yt-panel" aria-labelledby="runtime-settings-heading" style={{ display: 'grid', gap: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <SlidersHorizontal size={20} />
                    <div>
                      <h2 id="runtime-settings-heading" className="yt-section-title" style={{ margin: 0, fontSize: '1.08rem' }}>
                        Cài đặt Phát, Luồng Tải &amp; Giao diện
                      </h2>
                      <p style={{ margin: '2px 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                        Chọn từ các cấu hình định sẵn an toàn cho máy chủ và trình phát — không cần sửa mã nguồn.
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outlined"
                    size="small"
                    disabled={regenBusy}
                    startIcon={<RefreshCw size={15} />}
                    onClick={() => void handleRegenerateThumbnails()}
                  >
                    {regenBusy ? 'Đang tạo lại...' : 'Tạo lại ảnh thu nhỏ'}
                  </Button>
                </div>

                {settingsMsg && (
                  <p style={{ margin: 0, fontWeight: 700, color: 'var(--accent)', fontSize: '0.86rem' }} role="status">
                    {settingsMsg}
                  </p>
                )}

                {runtimeSettings && settingsOptions && (
                  <form onSubmit={(e) => void handleSaveSettings(e)} style={{ display: 'grid', gap: '16px' }}>
                    <div className="mv-form-grid">
                      <label className="mv-field">
                        <span className="field-label">Kích thước chunk stream video</span>
                        <select
                          className="yt-select"
                          aria-label="Kích thước chunk stream video"
                          value={runtimeSettings.stream_chunk_mb}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, stream_chunk_mb: Number(e.target.value) })}
                        >
                          {settingsOptions.stream_chunk_mb.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Hệ số tăng tải khi phát 2×</span>
                        <select
                          className="yt-select"
                          aria-label="Hệ số tăng tải khi phát 2×"
                          value={runtimeSettings.x2_boost_multiplier}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, x2_boost_multiplier: Number(e.target.value) })}
                        >
                          {settingsOptions.x2_boost_multiplier.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Tốc độ phát mặc định</span>
                        <select
                          className="yt-select"
                          aria-label="Tốc độ phát mặc định"
                          value={runtimeSettings.default_playback_rate}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, default_playback_rate: Number(e.target.value) })}
                        >
                          {settingsOptions.default_playback_rate.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Ngưỡng đánh dấu đã xem xong</span>
                        <select
                          className="yt-select"
                          aria-label="Ngưỡng đánh dấu đã xem xong"
                          value={runtimeSettings.completion_threshold_pct}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, completion_threshold_pct: Number(e.target.value) })}
                        >
                          {settingsOptions.completion_threshold_pct.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Độ phân giải ảnh bìa / thumbnail</span>
                        <select
                          className="yt-select"
                          aria-label="Độ phân giải ảnh bìa"
                          value={runtimeSettings.thumbnail_preset}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, thumbnail_preset: e.target.value })}
                        >
                          {settingsOptions.thumbnail_preset.map((o) => (
                            <option key={o.key} value={o.key}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Số video mỗi trang Thư viện</span>
                        <select
                          className="yt-select"
                          aria-label="Số video mỗi trang Thư viện"
                          value={runtimeSettings.library_page_size}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, library_page_size: Number(e.target.value) })}
                        >
                          {settingsOptions.library_page_size.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Số truyện mỗi trang</span>
                        <select
                          className="yt-select"
                          aria-label="Số truyện mỗi trang"
                          value={runtimeSettings.comics_page_size}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, comics_page_size: Number(e.target.value) })}
                        >
                          {settingsOptions.comics_page_size.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Số hình ảnh mỗi trang</span>
                        <select
                          className="yt-select"
                          aria-label="Số hình ảnh mỗi trang"
                          value={runtimeSettings.images_page_size}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, images_page_size: Number(e.target.value) })}
                        >
                          {settingsOptions.images_page_size.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Cửa sổ tải trang truyện</span>
                        <select
                          className="yt-select"
                          aria-label="Cửa sổ tải trang truyện"
                          value={runtimeSettings.comic_window_size}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, comic_window_size: Number(e.target.value) })}
                        >
                          {settingsOptions.comic_window_size.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Chế độ đọc truyện mặc định</span>
                        <select
                          className="yt-select"
                          aria-label="Chế độ đọc truyện mặc định"
                          value={runtimeSettings.comic_default_mode}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, comic_default_mode: e.target.value as 'strip' | 'single' })}
                        >
                          {settingsOptions.comic_default_mode.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Kích thước chunk upload video</span>
                        <select
                          className="yt-select"
                          aria-label="Kích thước chunk upload video"
                          value={runtimeSettings.upload_chunk_mb}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, upload_chunk_mb: Number(e.target.value) })}
                        >
                          {settingsOptions.upload_chunk_mb.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Số ảnh mỗi đợt đẩy truyện</span>
                        <select
                          className="yt-select"
                          aria-label="Số ảnh mỗi đợt đẩy truyện"
                          value={runtimeSettings.comic_upload_batch_files}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, comic_upload_batch_files: Number(e.target.value) })}
                        >
                          {settingsOptions.comic_upload_batch_files.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Giới hạn MB mỗi đợt đẩy truyện</span>
                        <select
                          className="yt-select"
                          aria-label="Giới hạn MB mỗi đợt đẩy truyện"
                          value={runtimeSettings.comic_upload_batch_mb}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, comic_upload_batch_mb: Number(e.target.value) })}
                        >
                          {settingsOptions.comic_upload_batch_mb.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>

                      <label className="mv-field">
                        <span className="field-label">Thời gian chờ tối đa tác vụ nền</span>
                        <select
                          className="yt-select"
                          aria-label="Thời gian chờ tác vụ nền"
                          value={runtimeSettings.job_timeout_seconds}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, job_timeout_seconds: Number(e.target.value) })}
                        >
                          {settingsOptions.job_timeout_seconds.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="mv-form-footer">
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                        <Switch
                          size="small"
                          checked={runtimeSettings.autoplay_next_default}
                          onChange={(e) => setRuntimeSettings({ ...runtimeSettings, autoplay_next_default: e.target.checked })}
                        />
                        <span style={{ fontSize: '0.88rem', fontWeight: 600 }}>Tự động phát video tiếp theo</span>
                      </label>

                      <Button type="submit" variant="contained" disabled={savingSettings}>
                        {savingSettings ? 'Đang áp dụng...' : 'Lưu cài đặt'}
                      </Button>
                    </div>
                  </form>
                )}
              </section>
            )}

            {adminTab === 'x' && <XSyncPanel />}
          </TabPanelMotion>
        </div>
      )}
    </div>
  );
}
