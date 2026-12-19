/**
 * Script chạy trực tiếp trên DevTools Console tại tab https://x.com (đã đăng nhập).
 * Tự động đọc Bookmarks & Likes trong mỗi lần xuất,
 * trích xuất link Ảnh & Video (kèm tên, @handle, duration_ms, link MP4/HLS, thumbnail)
 * và tải về file JSON để nhập vào MediaVault (SQLite).
 */
export function buildXBackupScannerScript(): string {
  return `(async () => {
  if (location.origin !== 'https://x.com') {
    alert('Hãy mở tab https://x.com (đã đăng nhập) rồi chạy lại script này.');
    return;
  }
  const getCookie = (name) => {
    const m = document.cookie.match(new RegExp('(?:^|;\\\\s*)' + name + '=([^;]+)'));
    return m ? decodeURIComponent(m[1]) : '';
  };
  const ct0 = getCookie('ct0');
  const twid = getCookie('twid').replace(/^u%3D|^u=/, '');
  if (!ct0) {
    alert('Không thấy cookie ct0 — hãy đăng nhập tài khoản X trước khi chạy.');
    return;
  }
  const BEARER = 'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
  const FEATURES = JSON.stringify({
    rweb_tipjar_consumption_enabled: true,
    responsive_web_graphql_exclude_directive_enabled: true,
    verified_phone_label_enabled: false,
    creator_subscriptions_tweet_preview_api_enabled: true,
    responsive_web_graphql_timeline_navigation_enabled: true,
    responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
    c9s_tweet_anatomy_moderator_badge_enabled: true,
    longform_notetweets_consumption_enabled: true,
    longform_notetweets_rich_text_read_enabled: true,
    longform_notetweets_inline_media_enabled: true,
    responsive_web_enhance_cards_enabled: false
  });
  const headers = {
    'authorization': BEARER,
    'x-csrf-token': ct0,
    'x-twitter-auth-type': 'OAuth2Session',
    'x-twitter-active-user': 'yes'
  };

  console.log('[MediaVault X] Đang kiểm tra phiên & tìm queryId mới nhất...');
  let bmQid = 'uzq6kQ3M0mZ2iR0yQ3kW6Q';
  let likesQid = 'eSSNbhgCHWMt9A30h4R7_g';
  try {
    const mainScript = [...document.querySelectorAll('script[src*="main."]')].map((s) => s.src).find(Boolean);
    if (mainScript) {
      const js = await fetch(mainScript).then((r) => r.text());
      const bmM = js.match(/queryId:"([A-Za-z0-9_-]{10,40})",operationName:"Bookmarks"/);
      const lkM = js.match(/queryId:"([A-Za-z0-9_-]{10,40})",operationName:"Likes"/);
      if (bmM) bmQid = bmM[1];
      if (lkM) likesQid = lkM[1];
    }
  } catch (e) { console.warn('[MediaVault X] Dùng queryId dự phòng:', e); }

  let userId = /^\\d+$/.test(twid) ? twid : '';
  if (!userId) {
    try {
      const me = await fetch('https://x.com/i/api/1.1/account/verify_credentials.json?skip_status=true&include_email=false', { headers, credentials: 'include' }).then((r) => r.json());
      userId = me.id_str || '';
    } catch {}
  }

  const unwrap = (r) => (r && r.tweet ? unwrap(r.tweet) : r);
  const extractTweets = (root, source) => {
    const out = [];
    let cursor = '';
    const queue = [root];
    const instructions = [];
    let foundTimeline = false;
    while (queue.length) {
      const cur = queue.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (Array.isArray(cur.instructions)) {
        foundTimeline = true;
        instructions.push(...cur.instructions);
        continue;
      }
      for (const v of Object.values(cur).reverse()) if (v && typeof v === 'object') queue.push(v);
    }
    if (!foundTimeline) throw new Error('Phản hồi X không chứa danh sách bài viết.');
    const pushTweet = (raw) => {
      const tw = unwrap(raw);
      const leg = tw && tw.legacy;
      if (!leg) return;
      if (leg.retweeted_status_result?.result) pushTweet(leg.retweeted_status_result.result);
      const tid = tw.rest_id || leg.id_str;
      if (!tid) return;
      const user = tw.core?.user_results?.result;
      const handle = user?.core?.screen_name || user?.legacy?.screen_name || '';
      const name = user?.core?.name || user?.legacy?.name || '';
      const text = leg.full_text || '';
      const media = leg.extended_entities?.media || leg.entities?.media || [];
      const parsedMedia = [];
      media.forEach((m, idx) => {
        if (!['video', 'animated_gif', 'photo'].includes(m.type)) return;
        const mk = m.media_key || m.id_str || (tid + '_' + (idx + 1));
        const thumb = m.media_url_https || '';
        const w = m.original_info?.width || 0;
        const h = m.original_info?.height || 0;
        let mediaUrl = thumb;
        let hlsUrl = '';
        let durationMs = 0;
        if (m.type === 'video' || m.type === 'animated_gif') {
          durationMs = m.video_info?.duration_millis || 0;
          let bestBr = -1;
          mediaUrl = '';
          for (const v of (m.video_info?.variants || [])) {
            if ((v.content_type || '').includes('mpegurl')) hlsUrl = hlsUrl || v.url;
            else if ((v.content_type || '').includes('mp4') && (v.bitrate || 0) >= bestBr) {
              bestBr = v.bitrate || 0;
              mediaUrl = v.url;
            }
          }
        } else if (mediaUrl.includes('pbs.twimg.com/media/') && !mediaUrl.includes('name=')) {
          mediaUrl += (mediaUrl.includes('?') ? '&' : '?') + 'name=orig';
        }
        if (mediaUrl || hlsUrl) {
          parsedMedia.push({
            tweet_id: tid,
            media_key: mk,
            source,
            author_handle: handle,
            author_name: name,
            title: (handle ? '@' + handle + ' — ' : '') + text.replace(/\\s+/g, ' ').trim().slice(0, 80),
            tweet_text: text,
            tweet_url: handle ? 'https://x.com/' + handle + '/status/' + tid : 'https://x.com/i/web/status/' + tid,
            media_type: m.type,
            duration_ms: durationMs,
            width: w,
            height: h,
            thumbnail_url: thumb,
            media_url: mediaUrl,
            hls_url: hlsUrl,
            tweet_created_at: leg.created_at || ''
          });
        }
      });
      out.push({ tweet_id: tid, media: parsedMedia });
    };
    for (const ins of instructions) {
      if (Array.isArray(ins.moduleItems)) {
        for (const it of ins.moduleItems) pushTweet(it?.item?.itemContent?.tweet_results?.result);
      }
      for (const e of (ins.entries || (ins.entry ? [ins.entry] : []))) {
        const c = e?.content;
        if (!c) continue;
        if (c.cursorType === 'Bottom' || String(e.entryId || '').startsWith('cursor-bottom-')) {
          if (c.value) cursor = c.value;
          continue;
        }
        if (c.itemContent?.tweet_results?.result) pushTweet(c.itemContent.tweet_results.result);
        if (Array.isArray(c.items)) c.items.forEach((it) => it?.item?.itemContent?.tweet_results?.result && pushTweet(it.item.itemContent.tweet_results.result));
      }
    }
    return { tweets: out, cursor };
  };

  const results = [];
  const maxPages = 25;
  const problems = [];
  for (const [src, op, qid] of [['bookmarks', 'Bookmarks', bmQid], ['likes', 'Likes', likesQid]]) {
    const startCount = results.length;
    const mediaKeys = new Set();
    const cursors = new Set();
    let cursor = '';
    let page = 1;
    try {
      if (src === 'likes' && !userId) throw new Error('Không xác định được ID tài khoản X.');
      for (; page <= maxPages; page++) {
        const vars = { count: 40, includePromotedContent: false };
        if (src === 'likes') vars.userId = userId;
        if (cursor) vars.cursor = cursor;
        const url = 'https://x.com/i/api/graphql/' + qid + '/' + op + '?variables=' + encodeURIComponent(JSON.stringify(vars)) + '&features=' + encodeURIComponent(FEATURES);
        const resp = await fetch(url, { headers, credentials: 'include' });
        if (!resp.ok) throw new Error('X trả về HTTP ' + resp.status + '.');
        const data = await resp.json();
        if (data?.errors?.length) {
          throw new Error('X trả về lỗi GraphQL: ' + (data.errors[0]?.message || 'không có chi tiết'));
        }
        const parsed = extractTweets(data?.data, src);
        for (const tw of parsed.tweets) {
          for (const item of tw.media) {
            const key = JSON.stringify([item.tweet_id, item.media_key]);
            if (mediaKeys.has(key)) continue;
            mediaKeys.add(key);
            results.push(item);
          }
        }
        if (!parsed.cursor) break;
        if (cursors.has(parsed.cursor)) throw new Error('X lặp lại con trỏ phân trang.');
        if (page === maxPages) throw new Error('Đã chạm giới hạn ' + maxPages + ' trang và X vẫn trả về trang tiếp theo.');
        cursors.add(parsed.cursor);
        cursor = parsed.cursor;
      }
      console.log('[MediaVault X]', op, 'đã quét xong:', results.length - startCount, 'ảnh/video.');
    } catch (error) {
      problems.push(op + ' (trang ' + page + '): ' + error.message);
    }
  }

  if (problems.length) console.warn('[MediaVault X] Quét chưa đầy đủ:', problems.join(' | '));
  if (results.length === 0) {
    if (!problems.length) console.log('[MediaVault X] Không có ảnh/video để xuất.');
    return;
  }
  const payload = { version: 1, exported_at: new Date().toISOString(), count: results.length, items: results };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'mediavault-x-catalog-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  console.log('[MediaVault X] Đã tạo file JSON ' + (problems.length ? 'một phần' : 'hoàn chỉnh') + ' với', results.length, 'ảnh & video.');
})();`;
}
