package xsync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"mediavault/internal/database"
)

const (
	xWebBearerToken        = "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA"
	defaultBookmarksQID    = "uzq6kQ3M0mZ2iR0yQ3kW6Q"
	defaultLikesQID        = "eSSNbhgCHWMt9A30h4R7_g"
	defaultDuplicateStop   = 5
	maxScanPagesPerSource  = 30
)

var (
	reMainBundleURL     = regexp.MustCompile(`https://abs\.twimg\.com/responsive-web/client-web[^"'\s]+/main\.[A-Za-z0-9._-]+\.js`)
	reQueryIDOperation  = regexp.MustCompile(`queryId:"([A-Za-z0-9_-]{10,40})",operationName:"(Bookmarks|Likes)"`)
	reCookieAuthToken   = regexp.MustCompile(`(?:^|[;\s])auth_token=([A-Za-z0-9%._-]+)`)
	reCookieCT0         = regexp.MustCompile(`(?:^|[;\s])ct0=([A-Za-z0-9%._-]+)`)
	reHeaderCT0         = regexp.MustCompile(`(?i)x-csrf-token\s*:\s*([A-Za-z0-9%._-]+)`)
)

// SessionImportRequest submits browser session credentials (Phương án A) in JSON, Netscape cookies.txt, cURL, or raw fields.
type SessionImportRequest struct {
	Raw       string `json:"raw"`
	AuthToken string `json:"auth_token"`
	CT0       string `json:"ct0"`
}

// ScanRequest triggers an on-demand active scan of Bookmarks and/or Likes using the saved X session.
type ScanRequest struct {
	Source              string `json:"source"`
	FullRescan          bool   `json:"full_rescan"`
	StopAfterDuplicates int    `json:"stop_after_duplicates"`
}

type scannedMediaItem struct {
	TweetID        string
	MediaKey       string
	Source         string
	AuthorHandle   string
	AuthorName     string
	Title          string
	TweetText      string
	TweetURL       string
	MediaType      string // "video", "animated_gif", "photo"
	DurationMs     int64
	Width          int
	Height         int
	ThumbnailURL   string
	MediaURL       string
	HLSURL         string
	TweetCreatedAt string
}

type scannedTweetEntry struct {
	TweetID string
	Media   []scannedMediaItem
}

// ParseSessionCredentials extracts auth_token and ct0 from direct inputs, JSON objects/arrays, Netscape cookies.txt, Cookie headers, or cURL text.
func ParseSessionCredentials(raw, directAuth, directCT0 string) (string, string, error) {
	auth := strings.TrimSpace(directAuth)
	ct0 := strings.TrimSpace(directCT0)
	text := strings.TrimSpace(raw)

	if text != "" {
		// 1. Try JSON (object, cookie array, or {cookies: [...]})
		if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
			var asObj map[string]any
			if json.Unmarshal([]byte(text), &asObj) == nil {
				if v, ok := asObj["auth_token"].(string); ok && strings.TrimSpace(v) != "" {
					auth = strings.TrimSpace(v)
				}
				if v, ok := asObj["ct0"].(string); ok && strings.TrimSpace(v) != "" {
					ct0 = strings.TrimSpace(v)
				}
				if cookiesAny, ok := asObj["cookies"].([]any); ok {
					a2, c2 := extractFromCookieAnySlice(cookiesAny)
					if a2 != "" {
						auth = a2
					}
					if c2 != "" {
						ct0 = c2
					}
				}
			}
			var asArr []any
			if (auth == "" || ct0 == "") && json.Unmarshal([]byte(text), &asArr) == nil {
				a2, c2 := extractFromCookieAnySlice(asArr)
				if auth == "" && a2 != "" {
					auth = a2
				}
				if ct0 == "" && c2 != "" {
					ct0 = c2
				}
			}
		}

		// 2. Try Netscape cookies.txt (tab-separated)
		if auth == "" || ct0 == "" {
			for _, line := range strings.Split(text, "\n") {
				line = strings.TrimSpace(line)
				if line == "" || strings.HasPrefix(line, "#") {
					continue
				}
				parts := strings.Split(line, "\t")
				if len(parts) >= 7 {
					name := strings.TrimSpace(parts[5])
					val := strings.TrimSpace(parts[6])
					if name == "auth_token" && auth == "" && val != "" {
						auth = val
					} else if name == "ct0" && ct0 == "" && val != "" {
						ct0 = val
					}
				}
			}
		}

		// 3. Try Cookie: / cURL header regex
		if auth == "" {
			if m := reCookieAuthToken.FindStringSubmatch(text); len(m) > 1 {
				auth = strings.TrimSpace(m[1])
			}
		}
		if ct0 == "" {
			if m := reCookieCT0.FindStringSubmatch(text); len(m) > 1 {
				ct0 = strings.TrimSpace(m[1])
			} else if m := reHeaderCT0.FindStringSubmatch(text); len(m) > 1 {
				ct0 = strings.TrimSpace(m[1])
			}
		}
	}

	auth = strings.Trim(auth, `"'`)
	ct0 = strings.Trim(ct0, `"'`)
	if auth == "" || ct0 == "" {
		return "", "", fmt.Errorf("%w: cần đủ cả auth_token và ct0 từ phiên đăng nhập X", ErrInvalidInput)
	}
	return auth, ct0, nil
}

func extractFromCookieAnySlice(arr []any) (string, string) {
	var auth, ct0 string
	for _, entry := range arr {
		m, ok := entry.(map[string]any)
		if !ok {
			continue
		}
		name, _ := m["name"].(string)
		val, _ := m["value"].(string)
		name = strings.TrimSpace(name)
		val = strings.TrimSpace(val)
		if name == "auth_token" && val != "" {
			auth = val
		} else if name == "ct0" && val != "" {
			ct0 = val
		}
	}
	return auth, ct0
}

// ImportSession parses session credentials, saves them to SQLite, and immediately verifies them against X.
func (s *Service) ImportSession(ctx context.Context, req SessionImportRequest) (ConnectionStatus, error) {
	auth, ct0, err := ParseSessionCredentials(req.Raw, req.AuthToken, req.CT0)
	if err != nil {
		return ConnectionStatus{}, err
	}
	cur, _, err := s.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, err
	}
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	if err := database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			INSERT INTO x_connections (
				id, account_handle, account_name, x_user_id, client_id, client_secret, redirect_uri,
				access_token, refresh_token, token_expires_at,
				auth_token, ct0, session_valid,
				auto_sync_enabled, sync_bookmarks, sync_likes, sync_interval_minutes,
				group_multi_photos_as_comic, last_error, created_at, updated_at
			) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, '', ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				auth_token = excluded.auth_token,
				ct0 = excluded.ct0,
				last_error = '',
				updated_at = excluded.updated_at`,
			cur.AccountHandle, cur.AccountName, cur.XUserID, cur.ClientID, cur.ClientSecret, cur.RedirectURI,
			cur.AccessToken, cur.RefreshToken, cur.TokenExpiresAt,
			auth, ct0,
			boolToInt(cur.AutoSyncEnabled), boolToInt(cur.SyncBookmarks), boolToInt(cur.SyncLikes),
			cur.SyncIntervalMinutes, boolToInt(cur.GroupMultiPhotosAsComic), nowStr, nowStr,
		)
		return err
	}); err != nil {
		return ConnectionStatus{}, err
	}
	return s.VerifySession(ctx)
}

// VerifySession checks whether the saved X session cookies (auth_token + ct0) are still valid.
func (s *Service) VerifySession(ctx context.Context) (ConnectionStatus, error) {
	conn, _, err := s.loadConnection(ctx)
	if err != nil {
		return ConnectionStatus{}, err
	}
	if conn.AuthToken == "" || conn.CT0 == "" {
		st, _, _, _ := s.GetStatus(ctx)
		return st, ErrSessionExpired
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.opts.VerifyCredsURL, nil)
	if err != nil {
		return ConnectionStatus{}, err
	}
	applyXSessionHeaders(req, conn.AuthToken, conn.CT0)

	resp, err := s.opts.HTTPClient.Do(req)
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	if err != nil {
		_ = s.persistSessionCheck(ctx, 0, conn.XUserID, conn.AccountHandle, conn.AccountName, "Không kết nối được tới X: "+err.Error(), nowStr)
		st, _, _, _ := s.GetStatus(ctx)
		return st, err
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		errMsg := fmt.Sprintf("Phiên X không hợp lệ hoặc đã hết hạn (HTTP %d)", resp.StatusCode)
		_ = s.persistSessionCheck(ctx, 0, conn.XUserID, conn.AccountHandle, conn.AccountName, errMsg, nowStr)
		st, _, _, _ := s.GetStatus(ctx)
		return st, ErrSessionExpired
	}

	var cred struct {
		IDStr      string `json:"id_str"`
		ID         int64  `json:"id"`
		ScreenName string `json:"screen_name"`
		Name       string `json:"name"`
	}
	if err := json.Unmarshal(body, &cred); err != nil || (cred.IDStr == "" && cred.ID == 0 && cred.ScreenName == "") {
		errMsg := "Phản hồi kiểm tra phiên X không hợp lệ"
		_ = s.persistSessionCheck(ctx, 0, conn.XUserID, conn.AccountHandle, conn.AccountName, errMsg, nowStr)
		st, _, _, _ := s.GetStatus(ctx)
		return st, ErrSessionExpired
	}
	uid := cred.IDStr
	if uid == "" && cred.ID > 0 {
		uid = strconv.FormatInt(cred.ID, 10)
	}
	if uid == "" {
		uid = conn.XUserID
	}
	if err := s.persistSessionCheck(ctx, 1, uid, cred.ScreenName, cred.Name, "", nowStr); err != nil {
		return ConnectionStatus{}, err
	}
	st, _, _, err := s.GetStatus(ctx)
	return st, err
}

func (s *Service) persistSessionCheck(ctx context.Context, valid int, uid, handle, name, errMsg, nowStr string) error {
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_connections
			SET session_valid = ?, x_user_id = CASE WHEN ? != '' THEN ? ELSE x_user_id END,
			    account_handle = CASE WHEN ? != '' THEN ? ELSE account_handle END,
			    account_name = CASE WHEN ? != '' THEN ? ELSE account_name END,
			    session_checked_at = ?, last_error = ?, updated_at = ?
			WHERE id = 1`,
			valid, uid, uid, handle, handle, name, name, nowStr, errMsg, nowStr,
		)
		return err
	})
}

func applyXSessionHeaders(req *http.Request, authToken, ct0 string) {
	req.Header.Set("Authorization", xWebBearerToken)
	req.Header.Set("Cookie", fmt.Sprintf("auth_token=%s; ct0=%s", authToken, ct0))
	req.Header.Set("x-csrf-token", ct0)
	req.Header.Set("x-twitter-auth-type", "OAuth2Session")
	req.Header.Set("x-twitter-active-user", "yes")
	req.Header.Set("x-twitter-client-language", "en")
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	req.Header.Set("Referer", "https://x.com/")
}

// StartScan verifies the X session and enqueues an active Bookmarks/Likes scan job with duplicate early-stop.
func (s *Service) StartScan(ctx context.Context, req ScanRequest) (SyncJob, error) {
	src := strings.ToLower(strings.TrimSpace(req.Source))
	if src == "" {
		src = SourceBoth
	}
	switch src {
	case SourceBookmarks, SourceLikes, SourceBoth:
	default:
		return SyncJob{}, fmt.Errorf("%w: source must be bookmarks, likes, or both", ErrInvalidInput)
	}
	req.Source = src
	if req.FullRescan {
		req.StopAfterDuplicates = 0
	} else if req.StopAfterDuplicates <= 0 {
		req.StopAfterDuplicates = defaultDuplicateStop
	}

	if _, err := s.VerifySession(ctx); err != nil {
		return SyncJob{}, err
	}

	job, err := s.createJob(ctx, "scan_"+src)
	if err != nil {
		return SyncJob{}, err
	}
	s.mu.Lock()
	s.scanQueue[job.ID] = req
	s.mu.Unlock()
	s.signal()
	return job, nil
}

func (s *Service) executeSessionScanJob(jobCtx, dbCtx context.Context, jobID string, req ScanRequest) {
	conn, _, err := s.loadConnection(dbCtx)
	if err != nil || conn.AuthToken == "" || conn.CT0 == "" {
		s.finishJob(dbCtx, jobID, JobStatusFailed, 0, 0, 0, 0, "Phiên X không khả dụng")
		return
	}

	s.updateJobProgress(dbCtx, jobID, JobStatusRunning, 0, 0, 0, 0, "Đang đồng bộ queryId X mới nhất...", "")
	bmQID, likesQID := s.resolveGraphQLQueryIDs(jobCtx, conn)

	var sources []string
	switch req.Source {
	case SourceBookmarks:
		sources = []string{SourceBookmarks}
	case SourceLikes:
		sources = []string{SourceLikes}
	default:
		sources = []string{SourceBookmarks, SourceLikes}
	}

	totalScanned := 0
	totalSaved := 0
	totalSkippedDup := 0
	totalErrors := 0
	var notes []string

	for _, src := range sources {
		if jobCtx.Err() != nil {
			return
		}
		qid := bmQID
		opName := "Bookmarks"
		if src == SourceLikes {
			qid = likesQID
			opName = "Likes"
		}

		cursor := ""
		consecutiveDup := 0
		stoppedByDup := false

		for page := 1; page <= maxScanPagesPerSource; page++ {
			if jobCtx.Err() != nil {
				return
			}
			label := fmt.Sprintf("Đang quét %s trang %d · +%d media mới · %d trùng", opName, page, totalSaved, totalSkippedDup)
			s.updateJobProgress(dbCtx, jobID, JobStatusRunning, totalScanned, totalSaved, totalSkippedDup, totalErrors, label, "")

			tweets, nextCursor, fetchErr := s.fetchGraphQLTimelinePage(jobCtx, conn, qid, opName, cursor)
			if fetchErr != nil {
				totalErrors++
				notes = append(notes, fmt.Sprintf("%s: %v", opName, fetchErr))
				if s.logger != nil {
					s.logger.Warn("x scan page failed", slog.String("source", src), slog.Int("page", page), slog.String("error", fetchErr.Error()))
				}
				break
			}
			if len(tweets) == 0 {
				break
			}

			for _, tw := range tweets {
				if jobCtx.Err() != nil {
					return
				}
				totalScanned++
				seen, serr := s.hasScannedTweet(dbCtx, src, tw.TweetID)
				if serr == nil && seen {
					totalSkippedDup++
					consecutiveDup++
					if req.StopAfterDuplicates > 0 && consecutiveDup >= req.StopAfterDuplicates {
						stoppedByDup = true
						notes = append(notes, fmt.Sprintf("%s: gặp %d bài trùng liên tiếp, tự động dừng quét", opName, req.StopAfterDuplicates))
						break
					}
					continue
				}

				consecutiveDup = 0
				_ = s.markTweetScanned(dbCtx, src, tw.TweetID)
				for _, m := range tw.Media {
					inserted, uerr := s.upsertCatalogItem(dbCtx, m)
					if uerr != nil {
						totalErrors++
					} else if inserted {
						totalSaved++
					}
				}
			}

			s.updateJobProgress(dbCtx, jobID, JobStatusRunning, totalScanned, totalSaved, totalSkippedDup, totalErrors, label, "")
			if stoppedByDup || nextCursor == "" || nextCursor == cursor {
				break
			}
			cursor = nextCursor
		}
	}

	summaryMsg := strings.Join(notes, " · ")
	finalStatus := JobStatusCompleted
	if totalErrors > 0 && totalSaved == 0 && totalSkippedDup == 0 {
		finalStatus = JobStatusFailed
		if summaryMsg == "" {
			summaryMsg = "Không thể quét danh sách từ X."
		}
	} else if totalErrors > 0 {
		finalStatus = JobStatusCompletedWithErrors
	}
	s.finishJob(dbCtx, jobID, finalStatus, totalScanned, totalSaved, totalSkippedDup, totalErrors, summaryMsg)
	s.recordConnectionSyncResult(dbCtx, summaryMsg)
}

func (s *Service) resolveGraphQLQueryIDs(ctx context.Context, conn connectionRow) (string, string) {
	bmQID := strings.TrimSpace(conn.BookmarksQueryID)
	likesQID := strings.TrimSpace(conn.LikesQueryID)
	if bmQID == "" {
		bmQID = defaultBookmarksQID
	}
	if likesQID == "" {
		likesQID = defaultLikesQID
	}

	homeReq, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(s.opts.WebBaseURL, "/")+"/home", nil)
	if err != nil {
		return bmQID, likesQID
	}
	applyXSessionHeaders(homeReq, conn.AuthToken, conn.CT0)
	resp, err := s.opts.HTTPClient.Do(homeReq)
	if err != nil {
		return bmQID, likesQID
	}
	htmlBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return bmQID, likesQID
	}

	bundleURL := reMainBundleURL.FindString(string(htmlBytes))
	if bundleURL == "" {
		return bmQID, likesQID
	}
	bReq, err := http.NewRequestWithContext(ctx, http.MethodGet, bundleURL, nil)
	if err != nil {
		return bmQID, likesQID
	}
	bResp, err := s.opts.HTTPClient.Do(bReq)
	if err != nil {
		return bmQID, likesQID
	}
	jsBytes, _ := io.ReadAll(io.LimitReader(bResp.Body, 12*1024*1024))
	_ = bResp.Body.Close()
	if bResp.StatusCode != http.StatusOK {
		return bmQID, likesQID
	}

	for _, m := range reQueryIDOperation.FindAllStringSubmatch(string(jsBytes), -1) {
		if len(m) >= 3 {
			switch m[2] {
			case "Bookmarks":
				bmQID = m[1]
			case "Likes":
				likesQID = m[1]
			}
		}
	}

	_ = database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx, `
			UPDATE x_connections SET bookmarks_query_id = ?, likes_query_id = ? WHERE id = 1`,
			bmQID, likesQID,
		)
		return err
	})
	return bmQID, likesQID
}

func (s *Service) fetchGraphQLTimelinePage(
	ctx context.Context,
	conn connectionRow,
	queryID, opName, cursor string,
) ([]scannedTweetEntry, string, error) {
	vars := map[string]any{
		"count":                  40,
		"includePromotedContent": false,
	}
	if opName == "Likes" && conn.XUserID != "" {
		vars["userId"] = conn.XUserID
	}
	if cursor != "" {
		vars["cursor"] = cursor
	}
	varsJSON, _ := json.Marshal(vars)

	features := `{"rweb_tipjar_consumption_enabled":true,"responsive_web_graphql_exclude_directive_enabled":true,"verified_phone_label_enabled":false,"creator_subscriptions_tweet_preview_api_enabled":true,"responsive_web_graphql_timeline_navigation_enabled":true,"responsive_web_graphql_skip_user_profile_image_extensions_enabled":false,"c9s_tweet_anatomy_moderator_badge_enabled":true,"longform_notetweets_consumption_enabled":true,"longform_notetweets_rich_text_read_enabled":true,"longform_notetweets_inline_media_enabled":true,"responsive_web_enhance_cards_enabled":false}`

	endpoint := fmt.Sprintf("%s/%s/%s", strings.TrimRight(s.opts.GraphQLBaseURL, "/"), url.PathEscape(queryID), opName)
	u, err := url.Parse(endpoint)
	if err != nil {
		return nil, "", err
	}
	q := u.Query()
	q.Set("variables", string(varsJSON))
	q.Set("features", features)
	u.RawQuery = q.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, "", err
	}
	applyXSessionHeaders(req, conn.AuthToken, conn.CT0)
	resp, err := s.opts.HTTPClient.Do(req)
	if err != nil {
		return nil, "", err
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	_ = resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, "", ErrSessionExpired
	}
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("X GraphQL HTTP %d", resp.StatusCode)
	}

	var rawMap map[string]any
	if err := json.Unmarshal(body, &rawMap); err != nil {
		return nil, "", err
	}
	source := SourceBookmarks
	if opName == "Likes" {
		source = SourceLikes
	}
	tweets, bottomCursor := parseGraphQLTimelinePayload(rawMap, source)
	return tweets, bottomCursor, nil
}

func parseGraphQLTimelinePayload(root map[string]any, source string) ([]scannedTweetEntry, string) {
	instructions := findInstructionsSlice(root)
	var tweets []scannedTweetEntry
	var bottomCursor string
	seenInPage := make(map[string]bool)

	processEntry := func(entry map[string]any) {
		entryID, _ := entry["entryId"].(string)
		content, _ := entry["content"].(map[string]any)
		if content == nil {
			return
		}
		if curType, _ := content["cursorType"].(string); strings.EqualFold(curType, "Bottom") {
			if val, _ := content["value"].(string); val != "" {
				bottomCursor = val
			}
			return
		}
		if strings.HasPrefix(entryID, "cursor-bottom-") {
			if val, _ := content["value"].(string); val != "" {
				bottomCursor = val
			}
			return
		}

		// Handle single Tweet entry
		if itemContent, _ := content["itemContent"].(map[string]any); itemContent != nil {
			if twRes, _ := itemContent["tweet_results"].(map[string]any); twRes != nil {
				if parsed, ok := extractTweetEntryFromResult(twRes["result"], source); ok && !seenInPage[parsed.TweetID] {
					seenInPage[parsed.TweetID] = true
					tweets = append(tweets, parsed)
				}
			}
		}

		// Handle TimelineTimelineModule (conversations/threads)
		if items, _ := content["items"].([]any); len(items) > 0 {
			for _, itAny := range items {
				itMap, _ := itAny.(map[string]any)
				if itMap == nil {
					continue
				}
				itInner, _ := itMap["item"].(map[string]any)
				if itInner == nil {
					continue
				}
				ic, _ := itInner["itemContent"].(map[string]any)
				if ic == nil {
					continue
				}
				if twRes, _ := ic["tweet_results"].(map[string]any); twRes != nil {
					if parsed, ok := extractTweetEntryFromResult(twRes["result"], source); ok && !seenInPage[parsed.TweetID] {
						seenInPage[parsed.TweetID] = true
						tweets = append(tweets, parsed)
					}
				}
			}
		}
	}

	for _, instrAny := range instructions {
		instr, _ := instrAny.(map[string]any)
		if instr == nil {
			continue
		}
		if entries, ok := instr["entries"].([]any); ok {
			for _, eAny := range entries {
				if eMap, ok := eAny.(map[string]any); ok {
					processEntry(eMap)
				}
			}
		}
		if eMap, ok := instr["entry"].(map[string]any); ok {
			processEntry(eMap)
		}
	}

	return tweets, bottomCursor
}

func findInstructionsSlice(node any) []any {
	switch v := node.(type) {
	case map[string]any:
		if instr, ok := v["instructions"].([]any); ok {
			return instr
		}
		for _, child := range v {
			if found := findInstructionsSlice(child); len(found) > 0 {
				return found
			}
		}
	case []any:
		for _, child := range v {
			if found := findInstructionsSlice(child); len(found) > 0 {
				return found
			}
		}
	}
	return nil
}

func unwrapTweetResult(raw any) map[string]any {
	m, _ := raw.(map[string]any)
	if m == nil {
		return nil
	}
	if inner, ok := m["tweet"].(map[string]any); ok {
		return unwrapTweetResult(inner)
	}
	return m
}

func extractTweetEntryFromResult(raw any, source string) (scannedTweetEntry, bool) {
	tw := unwrapTweetResult(raw)
	if tw == nil {
		return scannedTweetEntry{}, false
	}
	legacy, _ := tw["legacy"].(map[string]any)
	if legacy == nil {
		return scannedTweetEntry{}, false
	}

	// If pure retweet, inspect retweeted tweet media if main has none
	if rt, _ := legacy["retweeted_status_result"].(map[string]any); rt != nil {
		if rtEntry, ok := extractTweetEntryFromResult(rt["result"], source); ok && len(rtEntry.Media) > 0 {
			return rtEntry, true
		}
	}

	tweetID, _ := tw["rest_id"].(string)
	if tweetID == "" {
		tweetID, _ = legacy["id_str"].(string)
	}
	if strings.TrimSpace(tweetID) == "" {
		return scannedTweetEntry{}, false
	}

	fullText, _ := legacy["full_text"].(string)
	createdAt, _ := legacy["created_at"].(string)
	var authorHandle, authorName string
	if core, _ := tw["core"].(map[string]any); core != nil {
		if uRes, _ := core["user_results"].(map[string]any); uRes != nil {
			if uObj, _ := uRes["result"].(map[string]any); uObj != nil {
				if uLeg, _ := uObj["legacy"].(map[string]any); uLeg != nil {
					authorHandle, _ = uLeg["screen_name"].(string)
					authorName, _ = uLeg["name"].(string)
				}
			}
		}
	}

	var mediaRaw []any
	if ext, _ := legacy["extended_entities"].(map[string]any); ext != nil {
		mediaRaw, _ = ext["media"].([]any)
	}
	if len(mediaRaw) == 0 {
		if ent, _ := legacy["entities"].(map[string]any); ent != nil {
			mediaRaw, _ = ent["media"].([]any)
		}
	}

	tweetURL := fmt.Sprintf("https://x.com/%s/status/%s", authorHandle, tweetID)
	if authorHandle == "" {
		tweetURL = fmt.Sprintf("https://x.com/i/web/status/%s", tweetID)
	}

	var mediaList []scannedMediaItem
	for idx, mAny := range mediaRaw {
		mMap, _ := mAny.(map[string]any)
		if mMap == nil {
			continue
		}
		mType, _ := mMap["type"].(string)
		mType = strings.ToLower(strings.TrimSpace(mType))
		if mType != "video" && mType != "animated_gif" && mType != "photo" {
			continue
		}
		mk, _ := mMap["media_key"].(string)
		if mk == "" {
			if idStr, _ := mMap["id_str"].(string); idStr != "" {
				mk = idStr
			} else {
				mk = fmt.Sprintf("%s_%d", tweetID, idx+1)
			}
		}
		thumbURL, _ := mMap["media_url_https"].(string)
		var width, height int
		if origInfo, _ := mMap["original_info"].(map[string]any); origInfo != nil {
			width = asInt(origInfo["width"])
			height = asInt(origInfo["height"])
		}

		var bestMP4, hlsURL string
		var durationMs int64
		if mType == "video" || mType == "animated_gif" {
			if vi, _ := mMap["video_info"].(map[string]any); vi != nil {
				durationMs = int64(asInt(vi["duration_millis"]))
				bestBitrate := -1
				if variants, _ := vi["variants"].([]any); variants != nil {
					for _, vAny := range variants {
						vMap, _ := vAny.(map[string]any)
						if vMap == nil {
							continue
						}
						ct, _ := vMap["content_type"].(string)
						vURL, _ := vMap["url"].(string)
						if vURL == "" {
							continue
						}
						ctLower := strings.ToLower(ct)
						if strings.Contains(ctLower, "mpegurl") || strings.Contains(strings.ToLower(vURL), ".m3u8") {
							if hlsURL == "" {
								hlsURL = vURL
							}
						} else if strings.Contains(ctLower, "mp4") {
							br := asInt(vMap["bitrate"])
							if br >= bestBitrate {
								bestBitrate = br
								bestMP4 = vURL
							}
						}
					}
				}
			}
		} else {
			bestMP4 = thumbURL
			if strings.Contains(bestMP4, "pbs.twimg.com/media/") && !strings.Contains(bestMP4, "name=") {
				if strings.Contains(bestMP4, "?") {
					bestMP4 += "&name=orig"
				} else {
					bestMP4 += "?name=orig"
				}
			}
		}

		if bestMP4 == "" && hlsURL == "" {
			continue
		}

		title := buildXTitle(resolvedTweetMedia{
			TweetID:      tweetID,
			AuthorHandle: authorHandle,
			TweetText:    fullText,
		})
		mediaList = append(mediaList, scannedMediaItem{
			TweetID:        tweetID,
			MediaKey:       mk,
			Source:         source,
			AuthorHandle:   authorHandle,
			AuthorName:     authorName,
			Title:          title,
			TweetText:      fullText,
			TweetURL:       tweetURL,
			MediaType:      mType,
			DurationMs:     durationMs,
			Width:          width,
			Height:         height,
			ThumbnailURL:   thumbURL,
			MediaURL:       bestMP4,
			HLSURL:         hlsURL,
			TweetCreatedAt: createdAt,
		})
	}

	return scannedTweetEntry{
		TweetID: tweetID,
		Media:   mediaList,
	}, true
}

func asInt(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	case json.Number:
		n, _ := x.Int64()
		return int(n)
	case string:
		n, _ := strconv.Atoi(x)
		return n
	default:
		return 0
	}
}

func (s *Service) hasScannedTweet(ctx context.Context, source, tweetID string) (bool, error) {
	var cnt int
	err := s.db.SQL.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM x_scanned_tweets WHERE source = ? AND tweet_id = ?`,
		source, tweetID,
	).Scan(&cnt)
	return cnt > 0, err
}

func (s *Service) markTweetScanned(ctx context.Context, source, tweetID string) error {
	nowStr := s.nowFunc().Format(time.RFC3339Nano)
	return database.RetryBusy(ctx, func() error {
		_, err := s.db.SQL.ExecContext(ctx,
			`INSERT OR IGNORE INTO x_scanned_tweets (source, tweet_id, first_seen_at) VALUES (?, ?, ?)`,
			source, tweetID, nowStr,
		)
		return err
	})
}

func stableCatalogID(tweetID, mediaKey string) string {
	sum := sha256.Sum256([]byte("xcat:" + tweetID + ":" + mediaKey))
	return "xc_" + hex.EncodeToString(sum[:10])
}
