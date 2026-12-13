import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { BookOpen, Film, Image as ImageIcon, Search, Smartphone, X } from 'lucide-react';
import { resolveApiUrl } from '../../api/client';
import type { UnifiedSearchResponse } from '../../api/types';
import { PANEL_TRANSITION } from '../../theme/motionTokens';
import { isEditableElement } from '../../utils/format';
import { buildViewerNavState } from '../../utils/listRollback';
import { loadRecentSearches, recordRecentSearch, runUnifiedSearch } from './searchEngine';

export function HeaderSearchBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const urlQuery = location.pathname === '/search' ? searchParams.get('q') || '' : '';
  const [value, setValue] = useState(urlQuery);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<UnifiedSearchResponse | null>(null);
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches());

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (location.pathname === '/search') {
      setValue(searchParams.get('q') || '');
    }
  }, [location.pathname, searchParams]);

  // Global "/" shortcut focuses unified omni-search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === '/' && !isEditableElement(document.activeElement) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  // Click outside closes popover
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  // Debounced live categorized preview across Videos, Shorts, Comics, and Images
  useEffect(() => {
    const trimmed = value.trim();
    if (!trimmed) {
      setResults(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      runUnifiedSearch(trimmed, { type: 'all', limit: 4, signal: controller.signal })
        .then((res) => {
          if (!controller.signal.aborted) {
            setResults(res);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setResults(null);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [value]);

  function submitSearch(rawQuery: string) {
    const trimmed = rawQuery.trim();
    setOpen(false);
    if (!trimmed) {
      navigate('/search');
      return;
    }
    setRecent(recordRecentSearch(trimmed));
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
  }

  const trimmed = value.trim();
  const hasAnyMatches = Boolean(results && results.total > 0);

  return (
    <div ref={rootRef} className="mv-omni-search" style={{ position: 'relative', flex: '1 1 320px', maxWidth: '580px' }}>
      <form
        className="yt-search-form"
        role="search"
        aria-label="Tìm kiếm đa năng"
        onSubmit={(e) => {
          e.preventDefault();
          submitSearch(value);
        }}
      >
        <div className="yt-search-input-wrap" style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
          <input
            ref={inputRef}
            type="search"
            className="yt-search-input"
            placeholder="Tìm video, shorts, truyện, hình ảnh... (/)"
            aria-label="Tìm kiếm tất cả nội dung"
            value={value}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setValue(e.target.value);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                e.preventDefault();
              }
            }}
          />
          {value && (
            <button
              type="button"
              className="yt-search-clear"
              aria-label="Xóa từ khóa tìm kiếm"
              onClick={() => {
                setValue('');
                setResults(null);
                inputRef.current?.focus();
              }}
              style={{
                position: 'absolute',
                right: '8px',
                background: 'transparent',
                border: 'none',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: '28px',
                minHeight: '28px',
              }}
            >
              <X size={15} />
            </button>
          )}
        </div>
        <button type="submit" className="yt-search-submit" aria-label="Tìm kiếm">
          <Search size={18} aria-hidden="true" />
        </button>
      </form>

      <AnimatePresence>
        {open && (trimmed.length > 0 || recent.length > 0) && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.99 }}
            transition={PANEL_TRANSITION}
            role="region"
            aria-label="Kết quả tìm kiếm nhanh"
            className="mv-omni-dropdown"
            style={{
              position: 'absolute',
              top: 'calc(100% + 8px)',
              left: 0,
              right: 0,
              maxHeight: '72vh',
              overflowY: 'auto',
              borderRadius: '16px',
              background: 'var(--bg-elevated)',
              border: 'var(--border-ink)',
              boxShadow: 'var(--shadow-hard)',
              padding: '12px',
              zIndex: 60,
              display: 'grid',
              gap: '12px',
            }}
          >
            {!trimmed ? (
              <div>
                <p style={{ margin: '0 0 8px', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                  Tìm kiếm gần đây
                </p>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {recent.map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="yt-chip"
                      onClick={() => {
                        setValue(q);
                        submitSearch(q);
                      }}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : loading && !results ? (
              <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>Đang tìm trong toàn bộ kho...</p>
            ) : !hasAnyMatches ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <span style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                  Không thấy kết quả cho &ldquo;{trimmed}&rdquo;
                </span>
                <button type="button" className="yt-chip" onClick={() => submitSearch(trimmed)}>
                  Mở trang tìm kiếm
                </button>
              </div>
            ) : (
              <>
                {results!.videos.items.length > 0 && (
                  <section>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                      <Film size={14} /> <span>Video 16:9 ({results!.videos.total})</span>
                    </div>
                    <div style={{ display: 'grid', gap: '4px' }}>
                      {results!.videos.items.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          className="mv-omni-item"
                          onClick={() => {
                            setOpen(false);
                            setRecent(recordRecentSearch(trimmed));
                            navigate(`/watch/${v.id}`, {
                              state: buildViewerNavState({ kind: 'video', route: '/library', focusId: v.id, q: trimmed }),
                            });
                          }}
                        >
                          {v.poster_url && (
                            <img src={resolveApiUrl(v.poster_url)} alt="" width={48} height={28} style={{ objectFit: 'cover', borderRadius: '6px' }} />
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.title}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {results!.shorts.items.length > 0 && (
                  <section>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                      <Smartphone size={14} /> <span>Shorts 9:16 ({results!.shorts.total})</span>
                    </div>
                    <div style={{ display: 'grid', gap: '4px' }}>
                      {results!.shorts.items.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className="mv-omni-item"
                          onClick={() => {
                            setOpen(false);
                            setRecent(recordRecentSearch(trimmed));
                            navigate(`/shorts/${s.id}`, {
                              state: buildViewerNavState({ kind: 'short', route: '/library', focusId: s.id }),
                            });
                          }}
                        >
                          {s.poster_url && (
                            <img src={resolveApiUrl(s.poster_url)} alt="" width={28} height={40} style={{ objectFit: 'cover', borderRadius: '6px' }} />
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {results!.comics.items.length > 0 && (
                  <section>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                      <BookOpen size={14} /> <span>Truyện ({results!.comics.total})</span>
                    </div>
                    <div style={{ display: 'grid', gap: '4px' }}>
                      {results!.comics.items.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="mv-omni-item"
                          onClick={() => {
                            setOpen(false);
                            setRecent(recordRecentSearch(trimmed));
                            navigate(`/comics/${c.id}`, {
                              state: buildViewerNavState({ kind: 'comic', route: '/comics', focusId: c.id, q: trimmed }),
                            });
                          }}
                        >
                          {c.cover_url && (
                            <img src={resolveApiUrl(c.cover_url)} alt="" width={32} height={42} style={{ objectFit: 'cover', borderRadius: '6px' }} />
                          )}
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.title} · {c.page_count} trang
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {results!.images.items.length > 0 && (
                  <section>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-secondary)' }}>
                      <ImageIcon size={14} /> <span>Hình ảnh ({results!.images.total})</span>
                    </div>
                    <div style={{ display: 'grid', gap: '4px' }}>
                      {results!.images.items.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          className="mv-omni-item"
                          onClick={() => {
                            setOpen(false);
                            setRecent(recordRecentSearch(trimmed));
                            navigate(`/images/${img.id}`, {
                              state: buildViewerNavState({ kind: 'image', route: '/images', focusId: img.id, q: trimmed }),
                            });
                          }}
                        >
                          <img src={resolveApiUrl(img.thumb_url)} alt="" width={36} height={36} style={{ objectFit: 'cover', borderRadius: '6px' }} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{img.title}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '4px', borderTop: '1px solid var(--border-subtle)' }}>
                  <button type="button" className="yt-chip is-active" onClick={() => submitSearch(trimmed)}>
                    Xem tất cả ({results!.total})
                  </button>
                </div>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
