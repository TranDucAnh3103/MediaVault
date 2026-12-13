import React, { useCallback, useEffect, useState } from 'react';
import { Button, Switch } from '@mui/material';
import { CheckCircle2, ExternalLink, Link2, RefreshCw, Unlink } from 'lucide-react';
import { ApiError, OfflineError, api } from '../../api/client';
import type { XStatusResponse } from '../../api/types';

export function XSyncPanel() {
  const [statusData, setStatusData] = useState<XStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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

  const load = useCallback(async () => {
    setLoading(true);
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

  useEffect(() => {
    const hasActiveJob = statusData?.jobs.some((j) => j.status === 'queued' || j.status === 'running');
    if (!hasActiveJob) return;
    const timer = window.setInterval(() => {
      void load();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [load, statusData?.jobs]);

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
      setNotice('Đã xếp hàng đồng bộ danh sách Lưu & Tim từ X về máy chủ.');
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

  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <section className="yt-admin-card" style={{ display: 'grid', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h2 className="mv-page-heading" style={{ margin: '0 0 4px', fontSize: '1.15rem' }}>
              Liên kết & Đồng bộ từ X (Twitter)
            </h2>
            <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
              {conn?.connected
                ? `Đã kết nối @${conn.account_handle} (${conn.account_name || 'X Account'})`
                : 'Liên kết qua OAuth 2.0 PKCE để tự động lấy Danh sách đã lưu (Bookmarks) & Tim (Likes), hoặc nhập link trực tiếp bên dưới.'}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {conn?.connected ? (
              <>
                <Button
                  variant="contained"
                  disabled={busyAction}
                  startIcon={<RefreshCw size={16} />}
                  onClick={() => void handleTriggerSync('both')}
                >
                  Đồng bộ Lưu & Tim
                </Button>
                <Button
                  variant="outlined"
                  color="error"
                  disabled={busyAction}
                  startIcon={<Unlink size={16} />}
                  onClick={() => void api.disconnectX().then(load)}
                >
                  Ngắt kết nối
                </Button>
              </>
            ) : (
              <Button
                variant="contained"
                disabled={busyAction || !clientId.trim()}
                startIcon={<ExternalLink size={16} />}
                onClick={() => void handleStartOAuth()}
              >
                Liên kết tài khoản X
              </Button>
            )}
          </div>
        </div>

        {error && <p style={{ margin: 0, color: 'var(--danger)', fontWeight: 700, fontSize: '0.86rem' }}>{error}</p>}
        {notice && (
          <p style={{ margin: 0, color: 'var(--accent)', fontWeight: 700, fontSize: '0.86rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <CheckCircle2 size={15} /> {notice}
          </p>
        )}

        <form onSubmit={(e) => void handleSaveConfig(e)} style={{ display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <label style={{ display: 'grid', gap: '4px' }}>
            <span className="field-label">X OAuth 2.0 Client ID</span>
            <input
              type="text"
              className="yt-select"
              placeholder="Client ID từ X Developer Portal"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </label>
          <label style={{ display: 'grid', gap: '4px' }}>
            <span className="field-label">Client Secret (tùy chọn cho Confidential App)</span>
            <input
              type="password"
              className="yt-select"
              placeholder={conn?.has_client_secret ? '•••••••• (đã lưu)' : 'Để trống nếu dùng PKCE'}
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </label>
          <label style={{ display: 'grid', gap: '4px' }}>
            <span className="field-label">Redirect URI</span>
            <input
              type="url"
              className="yt-select"
              value={redirectUri}
              onChange={(e) => setRedirectUri(e.target.value)}
            />
          </label>
          <label style={{ display: 'grid', gap: '4px' }}>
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

          <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.86rem' }}>
              <Switch size="small" checked={syncBookmarks} onChange={(e) => setSyncBookmarks(e.target.checked)} />
              <span>Lấy Bookmarks (Đã lưu)</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.86rem' }}>
              <Switch size="small" checked={syncLikes} onChange={(e) => setSyncLikes(e.target.checked)} />
              <span>Lấy Likes (Đã tim)</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.86rem' }}>
              <Switch size="small" checked={autoSyncEnabled} onChange={(e) => setAutoSyncEnabled(e.target.checked)} />
              <span>Tự động đồng bộ định kỳ</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.86rem' }}>
              <Switch size="small" checked={groupMultiPhotos} onChange={(e) => setGroupMultiPhotos(e.target.checked)} />
              <span>Gộp bài nhiều ảnh thành Truyện</span>
            </label>
            <Button type="submit" variant="outlined" size="small" disabled={savingConfig}>
              {savingConfig ? 'Đang lưu...' : 'Lưu cấu hình X'}
            </Button>
          </div>
        </form>
      </section>

      <section className="yt-admin-card" style={{ display: 'grid', gap: '10px' }}>
        <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <Link2 size={16} />
          <span>Nhập nhanh bằng Link bài đăng X hoặc JSON Archive (like.js / bookmarks)</span>
        </h3>
        <form onSubmit={(e) => void handleDirectImport(e)} style={{ display: 'grid', gap: '8px' }}>
          <textarea
            aria-label="Liên kết bài đăng X hoặc JSON Archive"
            rows={4}
            className="yt-select"
            style={{ width: '100%', padding: '10px', fontFamily: 'inherit', resize: 'vertical' }}
            placeholder={'https://x.com/username/status/189000000000000000\nhoặc dán nội dung X Archive likes JSON...'}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              Tự động tách Video, Short, Truyện nhiều ảnh hoặc Ảnh lẻ và chống trùng lặp.
            </span>
            <Button type="submit" variant="contained" disabled={busyAction || !importText.trim()}>
              Tải về & Đẩy lên kho
            </Button>
          </div>
        </form>
      </section>

      {!loading && statusData && (statusData.jobs.length > 0 || statusData.imported_items.length > 0) && (
        <section className="yt-admin-card" style={{ display: 'grid', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong>Lịch sử tác vụ X ({statusData.jobs.length}) · Đã nhập ({statusData.imported_items.length})</strong>
            <button type="button" className="yt-chip" onClick={() => void load()}>
              <RefreshCw size={13} /> <span>Cập nhật</span>
            </button>
          </div>
          {statusData.jobs.slice(0, 6).map((j) => (
            <div key={j.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '0.84rem', flexWrap: 'wrap' }}>
              <span>
                [{j.source}] {j.status} · +{j.imported_items} mới / {j.skipped_items} bỏ qua / {j.failed_items} lỗi
                {j.current_item ? ` (${j.current_item})` : ''}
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
