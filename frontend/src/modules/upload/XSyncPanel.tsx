import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Switch } from '@mui/material';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Eye,
  ExternalLink,
  FileJson,
  KeyRound,
  Link2,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Terminal,
  Unlink,
} from 'lucide-react';
import { ApiError, OfflineError, api } from '../../api/client';
import type { XStatusResponse } from '../../api/types';
import { XCatalogViewer } from './XCatalogViewer';
import { buildXBackupScannerScript } from './xBrowserScripts';

export function XSyncPanel() {
  const [statusData, setStatusData] = useState<XStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Phương án A: Session Cookie Import & On-Demand Scan
  const [sessionRaw, setSessionRaw] = useState('');
  const [authTokenInput, setAuthTokenInput] = useState('');
  const [ct0Input, setCt0Input] = useState('');
  const [scanSource, setScanSource] = useState<'both' | 'bookmarks' | 'likes'>('both');
  const [fullRescan, setFullRescan] = useState(false);

  // Catalog Drawer/Panel
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogRefresh, setCatalogRefresh] = useState(0);

  // Phương án B: Browser Console Script + JSON Import
  const [scriptCopied, setScriptCopied] = useState(false);
  const [showScriptPreview, setShowScriptPreview] = useState(false);
  const [catalogJsonText, setCatalogJsonText] = useState('');

  // Legacy / Advanced OAuth + Direct URL Import
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('');
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(false);
  const [syncBookmarks, setSyncBookmarks] = useState(true);
  const [syncLikes, setSyncLikes] = useState(true);
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState(60);
  const [groupMultiPhotos, setGroupMultiPhotos] = useState(true);
  const [importText, setImportText] = useState('');

  const [savingConfig, setSavingConfig] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const wasActiveScanRef = useRef(false);

  const load = useCallback(async () => {
    try {
      const data = await api.getXStatus();
      setStatusData(data);
      const c = data.connection;
      setClientId(c.client_id || '');
      setRedirectUri(c.redirect_uri || `${window.location.origin}/api/v1/integrations/x/oauth/callback`);
      setAutoSyncEnabled(c.auto_sync_enabled);
      setSyncBookmarks(c.sync_bookmarks);
      setSyncLikes(c.sync_likes);
      setSyncIntervalMinutes(c.sync_interval_minutes || 60);
      setGroupMultiPhotos(c.group_multi_photos_as_comic);
    } catch (err) {
      if (err instanceof OfflineError) setError('Đang ngoại tuyến.');
      else if (err instanceof ApiError) setError(err.message);
      else setError('Không thể tải trạng thái tích hợp X.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const activeJob = statusData?.jobs.find((j) => j.status === 'queued' || j.status === 'running') || null;

  useEffect(() => {
    const isScanActive = Boolean(activeJob && activeJob.source.startsWith('scan_'));
    if (wasActiveScanRef.current && !activeJob) {
      setCatalogRefresh((n) => n + 1);
      setCatalogOpen(true);
      setNotice('Quét đồng bộ X hoàn tất! Đã lưu danh sách ảnh & video vào SQLite.');
    }
    wasActiveScanRef.current = isScanActive;
  }, [activeJob]);

  useEffect(() => {
    if (!activeJob) return;
    const timer = window.setInterval(() => {
      void load();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [load, activeJob]);

  async function handleImportSession(e: React.FormEvent) {
    e.preventDefault();
    if (!sessionRaw.trim() && (!authTokenInput.trim() || !ct0Input.trim())) return;
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.importXSession({
        raw: sessionRaw.trim() || undefined,
        auth_token: authTokenInput.trim() || undefined,
        ct0: ct0Input.trim() || undefined,
      });
      setSessionRaw('');
      setAuthTokenInput('');
      setCt0Input('');
      setNotice(
        res.connection.session_valid
          ? `Phiên X hợp lệ! Đã liên kết @${res.connection.account_handle || 'account'}.`
          : 'Đã lưu phiên X nhưng X từ chối xác thực.',
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Phiên X không hợp lệ hoặc đã hết hạn.');
      await load();
    } finally {
      setBusyAction(false);
    }
  }

  async function handleVerifySession() {
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.verifyXSession();
      if (res.valid) {
        setNotice(`Phiên X còn hiệu lực (@${res.connection.account_handle || 'account'}).`);
      } else {
        setError(res.message || 'Phiên X đã hết hạn, vui lòng nạp lại cookie.');
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không kiểm tra được phiên X.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleStartScan() {
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      await api.startXScan({
        source: scanSource,
        full_rescan: fullRescan,
        stop_after_duplicates: fullRescan ? 0 : 5,
      });
      setNotice('Đang quét Bookmarks & Likes từ tài khoản X...');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể bắt đầu quét X.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleSessionFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setSessionRaw(text);
    e.target.value = '';
  }

  async function handleCopyScript() {
    const code = buildXBackupScannerScript({ stopAfterDuplicates: 5 });
    try {
      await navigator.clipboard.writeText(code);
      setScriptCopied(true);
      setNotice('Đã copy script! Mở tab x.com -> F12 -> Console -> Dán & Enter.');
      window.setTimeout(() => setScriptCopied(false), 3000);
    } catch {
      setShowScriptPreview(true);
    }
  }

  async function importCatalogRaw(raw: string) {
    if (!raw.trim()) return;
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.importXCatalogJSON(raw);
      setCatalogJsonText('');
      setCatalogRefresh((n) => n + 1);
      setCatalogOpen(true);
      setNotice(`Đã nhập ${res.imported} mục mới (${res.skipped} cập nhật/trùng) vào danh sách.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể nhập JSON danh sách X.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCatalogJsonFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    await importCatalogRaw(text);
    e.target.value = '';
  }

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    try {
      await api.updateXConfig({
        client_id: clientId.trim(),
        client_secret: clientSecret.trim() || undefined,
        redirect_uri: redirectUri.trim() || undefined,
        auto_sync_enabled: autoSyncEnabled,
        sync_bookmarks: syncBookmarks,
        sync_likes: syncLikes,
        sync_interval_minutes: syncIntervalMinutes,
        group_multi_photos_as_comic: groupMultiPhotos,
      });
      setClientSecret('');
      setNotice('Đã lưu cấu hình đồng bộ X.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không lưu được cấu hình X.');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleStartOAuth() {
    setBusyAction(true);
    setError(null);
    try {
      await api.updateXConfig({
        client_id: clientId.trim() || undefined,
        redirect_uri: redirectUri.trim() || undefined,
      });
      const res = await api.startXOAuth();
      window.location.assign(res.authorize_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể khởi tạo đăng nhập X.');
      setBusyAction(false);
    }
  }

  async function handleTriggerSync(source: 'bookmarks' | 'likes' | 'both') {
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      await api.triggerXSync(source);
      setNotice('Đã xếp hàng đồng bộ qua X OAuth API.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể kích hoạt đồng bộ X.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleDirectImport(e: React.FormEvent) {
    e.preventDefault();
    const raw = importText.trim();
    if (!raw) return;
    setBusyAction(true);
    setError(null);
    setNotice(null);
    try {
      const lines = raw
        .split(/[\r\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const looksLikeJSON = raw.startsWith('[') || raw.startsWith('{') || raw.includes('window.YTD');
      await api.importFromX(looksLikeJSON ? { raw_json: raw, source: 'import' } : { urls: lines, source: 'import' });
      setImportText('');
      setNotice('Đã thêm danh sách bài X vào hàng đợi tải về máy chủ.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể nhập dữ liệu X.');
    } finally {
      setBusyAction(false);
    }
  }

  const conn = statusData?.connection;
  const catalogTotal = conn?.catalog_total ?? 0;

  return (
    <div className="yt-page-stack">
      {/* PHƯƠNG ÁN A: Phiên X + Quét đồng bộ chủ động + Chống trùng 5 bài */}
      <section className="yt-admin-card" style={{ display: 'grid', gap: '16px' }}>
        <div className="mv-card-header">
          <div className="mv-card-header-copy">
            <h2 className="mv-page-heading" style={{ margin: '0 0 4px', fontSize: '1.15rem' }}>
              Quét đồng bộ X (Bookmarks &amp; Likes) · Phương án A
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {conn?.has_session_cookie && conn?.session_valid ? (
                <span className="mv-x-session-pill is-valid">
                  <ShieldCheck size={14} /> Phiên còn hiệu lực · @{conn.account_handle || 'account'}
                </span>
              ) : conn?.has_session_cookie ? (
                <span className="mv-x-session-pill is-invalid">
                  Phiên hết hạn hoặc chưa xác minh
                </span>
              ) : (
                <span className="mv-x-session-pill">Chưa nạp phiên đăng nhập X</span>
              )}
              <span style={{ fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                Kho SQLite: <strong>{conn?.catalog_videos ?? 0}</strong> video · <strong>{conn?.catalog_photos ?? 0}</strong> ảnh
              </span>
            </div>
          </div>

          <div className="mv-card-actions">
            <Button
              variant="outlined"
              size="small"
              disabled={busyAction || !conn?.has_session_cookie}
              startIcon={<ShieldCheck size={15} />}
              onClick={() => void handleVerifySession()}
            >
              Kiểm tra phiên
            </Button>
            <Button
              variant="contained"
              size="small"
              disabled={busyAction || Boolean(activeJob) || !conn?.has_session_cookie}
              startIcon={<ScanSearch size={15} />}
              onClick={() => void handleStartScan()}
            >
              {activeJob ? 'Đang quét...' : 'Quét đồng bộ ngay'}
            </Button>
            <Button
              variant={catalogOpen ? 'contained' : 'outlined'}
              color="secondary"
              size="small"
              startIcon={<Eye size={15} />}
              onClick={() => setCatalogOpen((v) => !v)}
            >
              Xem danh sách ({catalogTotal})
            </Button>
            {(conn?.has_session_cookie || conn?.connected) && (
              <Button
                variant="outlined"
                color="error"
                size="small"
                disabled={busyAction}
                startIcon={<Unlink size={15} />}
                onClick={() => void api.disconnectX().then(load)}
              >
                Xóa phiên
              </Button>
            )}
          </div>
        </div>

        {/* Active Loading Banner while Scanning or Downloading */}
        {activeJob && (
          <div className="mv-x-loading-banner" role="status" aria-live="polite">
            <div className="mv-slot-spinner" aria-hidden="true" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong style={{ display: 'block', fontSize: '0.92rem' }}>
                {activeJob.source.startsWith('scan_')
                  ? 'Đang quét danh sách Bookmarks & Likes trên X...'
                  : 'Đang tải media từ CDN X về máy chủ (không dùng tài khoản X)...'}
              </strong>
              <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {activeJob.current_item || 'Đang xử lý...'} · +{activeJob.imported_items} mới / {activeJob.skipped_items} trùng
                {activeJob.failed_items > 0 ? ` / ${activeJob.failed_items} lỗi` : ''}
              </span>
            </div>
            <button type="button" className="yt-chip" onClick={() => void api.cancelXJob(activeJob.id).then(load)}>
              Hủy
            </button>
          </div>
        )}

        {error && <p style={{ margin: 0, color: 'var(--danger)', fontWeight: 700, fontSize: '0.86rem' }}>{error}</p>}
        {notice && (
          <p style={{ margin: 0, color: 'var(--accent)', fontWeight: 700, fontSize: '0.86rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <CheckCircle2 size={15} /> {notice}
          </p>
        )}

        <div className="mv-switch-row">
          <label className="mv-field" style={{ flex: '0 1 220px' }}>
            <span className="field-label">Nguồn quét</span>
            <select
              className="yt-select"
              value={scanSource}
              onChange={(e) => setScanSource(e.target.value as typeof scanSource)}
            >
              <option value="both">Cả Bookmarks &amp; Likes</option>
              <option value="bookmarks">Chỉ Bookmarks (Đã lưu)</option>
              <option value="likes">Chỉ Likes (Đã tim)</option>
            </select>
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem', cursor: 'pointer' }}>
            <Switch size="small" checked={fullRescan} onChange={(e) => setFullRescan(e.target.checked)} />
            <span>Quét lại từ đầu (tắt dừng khi gặp 5 bài trùng liên tiếp)</span>
          </label>
        </div>

        {/* Import Cookie Session Form */}
        <form onSubmit={(e) => void handleImportSession(e)} style={{ display: 'grid', gap: '10px', paddingTop: '6px', borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: '0.92rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <KeyRound size={15} /> Nạp phiên X (JSON cookie / cookies.txt / Copy as cURL)
            </strong>
            <label className="yt-chip" style={{ cursor: 'pointer' }}>
              <FileJson size={14} /> <span>Chọn file JSON / cookies.txt</span>
              <input type="file" accept=".json,.txt" hidden onChange={(e) => void handleSessionFileSelect(e)} />
            </label>
          </div>
          <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            Lưu ý: Cookie <code>auth_token</code> của X có cờ <code>HttpOnly</code> nên script JS không tự đọc trực tiếp được. Hãy Export JSON từ tiện ích Cookie-Editor trên <code>x.com</code>, hoặc chuột phải 1 request trong DevTools Network &rarr; <em>Copy as cURL</em> rồi dán vào đây.
          </p>
          <textarea
            aria-label="Dán cookie JSON, cookies.txt hoặc Copy as cURL từ X"
            rows={3}
            className="yt-select"
            style={{ width: '100%', padding: '10px 12px', fontFamily: 'inherit', resize: 'vertical' }}
            placeholder={'Dán JSON Cookie-Editor ([{"name":"auth_token",...},{"name":"ct0",...}]) hoặc Copy as cURL...'}
            value={sessionRaw}
            onChange={(e) => setSessionRaw(e.target.value)}
          />
          <div className="mv-form-grid">
            <label className="mv-field">
              <span className="field-label">Hoặc nhập auth_token</span>
              <input
                type="password"
                className="yt-select"
                placeholder="auth_token..."
                value={authTokenInput}
                onChange={(e) => setAuthTokenInput(e.target.value)}
              />
            </label>
            <label className="mv-field">
              <span className="field-label">Và ct0 (x-csrf-token)</span>
              <input
                type="password"
                className="yt-select"
                placeholder="ct0..."
                value={ct0Input}
                onChange={(e) => setCt0Input(e.target.value)}
              />
            </label>
          </div>
          <div className="mv-form-footer mv-form-footer--end">
            <Button
              type="submit"
              variant="contained"
              size="small"
              disabled={busyAction || (!sessionRaw.trim() && (!authTokenInput.trim() || !ct0Input.trim()))}
            >
              Lưu &amp; Kiểm tra phiên X
            </Button>
          </div>
        </form>
      </section>

      {/* Catalog Viewer */}
      <XCatalogViewer
        open={catalogOpen}
        onClose={() => setCatalogOpen(false)}
        refreshSignal={catalogRefresh}
        onActionQueued={() => void load()}
      />

      {/* PHƯƠNG ÁN B (DỰ PHÒNG): Script chạy ngay trên tab x.com -> Xuất JSON -> Import */}
      <section className="yt-admin-card" style={{ display: 'grid', gap: '12px' }}>
        <div className="mv-card-header">
          <div className="mv-card-header-copy">
            <h3 style={{ margin: '0 0 4px', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Terminal size={16} />
              <span>Phương án B (Dự phòng): Script chạy trên X &rarr; Tải JSON &rarr; Import</span>
            </h3>
            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
              An toàn nhất cho tài khoản X (chạy trực tiếp bằng IP trình duyệt của bạn, tự động gắn cookie phiên hiện tại, tự dừng khi gặp 5 bài trùng liên tiếp và chỉ xuất link ảnh/video).
            </p>
          </div>
          <div className="mv-card-actions">
            <Button
              type="button"
              variant="outlined"
              size="small"
              startIcon={scriptCopied ? <Check size={15} /> : <ClipboardCopy size={15} />}
              onClick={() => void handleCopyScript()}
            >
              {scriptCopied ? 'Đã copy Script!' : 'Copy Script Quét X'}
            </Button>
            <label className="yt-chip" style={{ cursor: 'pointer' }}>
              <FileJson size={14} /> <span>Import file JSON từ X</span>
              <input type="file" accept=".json,application/json" hidden onChange={(e) => void handleCatalogJsonFileSelect(e)} />
            </label>
          </div>
        </div>

        <ol style={{ margin: 0, paddingLeft: '18px', fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'grid', gap: '4px' }}>
          <li>Mở tab <strong>x.com</strong> đã đăng nhập sẵn tài khoản X, nhấn <strong>F12</strong> &rarr; chuyển sang tab <strong>Console</strong>.</li>
          <li>Bấm <strong>Copy Script Quét X</strong> ở trên, dán vào Console rồi nhấn <strong>Enter</strong> (tự tải file <code>mediavault-x-catalog-*.json</code>).</li>
          <li>Chọn file JSON vừa tải bằng nút <strong>Import file JSON từ X</strong> hoặc dán vào ô bên dưới.</li>
        </ol>

        {showScriptPreview && (
          <textarea
            readOnly
            rows={4}
            className="yt-select"
            value={buildXBackupScannerScript({ stopAfterDuplicates: 5 })}
            onFocus={(e) => e.currentTarget.select()}
            style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.75rem' }}
          />
        )}

        <div style={{ display: 'grid', gap: '8px' }}>
          <textarea
            aria-label="Dán nội dung JSON xuất từ script X"
            rows={2}
            className="yt-select"
            style={{ width: '100%', padding: '10px 12px', fontFamily: 'inherit', resize: 'vertical' }}
            placeholder="Hoặc dán trực tiếp nội dung file mediavault-x-catalog-*.json vào đây..."
            value={catalogJsonText}
            onChange={(e) => setCatalogJsonText(e.target.value)}
          />
          <div className="mv-form-footer mv-form-footer--end">
            <Button
              type="button"
              variant="contained"
              size="small"
              disabled={busyAction || !catalogJsonText.trim()}
              onClick={() => void importCatalogRaw(catalogJsonText)}
            >
              Nạp JSON vào Danh sách
            </Button>
          </div>
        </div>
      </section>

      {/* Collapsible Advanced: OAuth 2.0 PKCE + Direct URL Import */}
      <details className="yt-admin-card">
        <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: '0.94rem' }}>
          Tùy chọn nâng cao: Liên kết X OAuth 2.0 API &amp; Nhập nhanh Link bài lẻ
        </summary>
        <div style={{ display: 'grid', gap: '16px', marginTop: '14px' }}>
          <form onSubmit={(e) => void handleSaveConfig(e)} style={{ display: 'grid', gap: '14px' }}>
            <div className="mv-form-grid">
              <label className="mv-field">
                <span className="field-label">X OAuth 2.0 Client ID</span>
                <input
                  type="text"
                  className="yt-select"
                  placeholder="Client ID từ X Developer Portal"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                />
              </label>
              <label className="mv-field">
                <span className="field-label">Client Secret (tùy chọn)</span>
                <input
                  type="password"
                  className="yt-select"
                  placeholder={conn?.has_client_secret ? '•••••••• (đã lưu)' : 'Để trống nếu dùng PKCE'}
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                />
              </label>
              <label className="mv-field">
                <span className="field-label">Redirect URI</span>
                <input
                  type="url"
                  className="yt-select"
                  value={redirectUri}
                  onChange={(e) => setRedirectUri(e.target.value)}
                />
              </label>
              <label className="mv-field">
                <span className="field-label">Chu kỳ tự động đồng bộ</span>
                <select
                  className="yt-select"
                  value={syncIntervalMinutes}
                  onChange={(e) => setSyncIntervalMinutes(Number(e.target.value))}
                >
                  <option value={15}>Mỗi 15 phút</option>
                  <option value={30}>Mỗi 30 phút</option>
                  <option value={60}>Mỗi 1 giờ</option>
                  <option value={180}>Mỗi 3 giờ</option>
                  <option value={360}>Mỗi 6 giờ</option>
                  <option value={1440}>Mỗi 24 giờ</option>
                </select>
              </label>
            </div>

            <div className="mv-switch-row">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.86rem', cursor: 'pointer' }}>
                <Switch size="small" checked={syncBookmarks} onChange={(e) => setSyncBookmarks(e.target.checked)} />
                <span>Lấy Bookmarks</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.86rem', cursor: 'pointer' }}>
                <Switch size="small" checked={syncLikes} onChange={(e) => setSyncLikes(e.target.checked)} />
                <span>Lấy Likes</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.86rem', cursor: 'pointer' }}>
                <Switch size="small" checked={autoSyncEnabled} onChange={(e) => setAutoSyncEnabled(e.target.checked)} />
                <span>Tự động đồng bộ</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.86rem', cursor: 'pointer' }}>
                <Switch size="small" checked={groupMultiPhotos} onChange={(e) => setGroupMultiPhotos(e.target.checked)} />
                <span>Gộp bài nhiều ảnh thành Truyện</span>
              </label>
            </div>

            <div className="mv-form-footer" style={{ justifyContent: 'space-between' }}>
              <div className="yt-scroll-row" style={{ gap: '8px' }}>
                {conn?.connected ? (
                  <Button
                    type="button"
                    variant="outlined"
                    size="small"
                    disabled={busyAction}
                    startIcon={<RefreshCw size={15} />}
                    onClick={() => void handleTriggerSync('both')}
                  >
                    Đồng bộ qua OAuth
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outlined"
                    size="small"
                    disabled={busyAction || !clientId.trim()}
                    startIcon={<ExternalLink size={15} />}
                    onClick={() => void handleStartOAuth()}
                  >
                    Liên kết OAuth 2.0
                  </Button>
                )}
              </div>
              <Button type="submit" variant="outlined" size="small" disabled={savingConfig}>
                {savingConfig ? 'Đang lưu...' : 'Lưu cấu hình'}
              </Button>
            </div>
          </form>

          <form onSubmit={(e) => void handleDirectImport(e)} style={{ display: 'grid', gap: '10px', paddingTop: '10px', borderTop: '1px solid var(--border)' }}>
            <strong style={{ fontSize: '0.9rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Link2 size={15} /> Nhập nhanh bằng Link bài đăng X lẻ hoặc Archive like.js
            </strong>
            <textarea
              aria-label="Liên kết bài đăng X hoặc JSON Archive"
              rows={3}
              className="yt-select"
              style={{ width: '100%', padding: '10px 12px', fontFamily: 'inherit', resize: 'vertical' }}
              placeholder={'https://x.com/username/status/189000000000000000\nhoặc dán nội dung X Archive like.js...'}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
            />
            <div className="mv-form-footer mv-form-footer--end">
              <Button type="submit" variant="outlined" size="small" disabled={busyAction || !importText.trim()}>
                Tải về &amp; Đẩy lên kho
              </Button>
            </div>
          </form>
        </div>
      </details>

      {!loading && statusData && statusData.jobs.length > 0 && (
        <section className="yt-admin-card" style={{ display: 'grid', gap: '10px' }}>
          <div className="mv-card-header" style={{ alignItems: 'center' }}>
            <strong>Lịch sử tác vụ X ({statusData.jobs.length})</strong>
            <button type="button" className="yt-chip" onClick={() => void load()}>
              <RefreshCw size={13} /> <span>Cập nhật</span>
            </button>
          </div>
          {statusData.jobs.slice(0, 6).map((j) => (
            <div key={j.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '0.83rem', flexWrap: 'wrap' }}>
              <span>
                [{j.source}] <strong>{j.status}</strong> · +{j.imported_items} mới / {j.skipped_items} trùng / {j.failed_items} lỗi
                {j.error_message ? ` — ${j.error_message}` : j.current_item ? ` (${j.current_item})` : ''}
              </span>
              {(j.status === 'queued' || j.status === 'running') && (
                <button type="button" className="yt-chip" onClick={() => void api.cancelXJob(j.id).then(load)}>
                  Hủy
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
