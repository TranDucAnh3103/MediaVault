package xsync

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"mediavault/internal/comics"
	"mediavault/internal/database"
	"mediavault/internal/images"
	"mediavault/internal/media"
	"mediavault/internal/playback"
	"mediavault/internal/storage"
)

func setupXSyncTestEnv(t *testing.T) (*database.DB, *storage.Manager, *comics.Repository, *images.Repository) {
	t.Helper()
	ctx := context.Background()
	root := t.TempDir()
	db, err := database.Open(ctx, filepath.Join(root, "database", "mv.db"), "WAL")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	store, err := storage.NewManager(storage.Options{DataRoot: root})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}
	return db, store, comics.NewRepository(db), images.NewRepository(db)
}

func TestParseSessionCredentialsFormats(t *testing.T) {
	// 1. Direct fields
	a, c, err := ParseSessionCredentials("", "tok1", "ct0_1")
	if err != nil || a != "tok1" || c != "ct0_1" {
		t.Fatalf("direct failed: %q %q %v", a, c, err)
	}

	// 2. Cookie-Editor JSON array
	arrJSON := `[{"name":"guest_id","value":"g1"},{"name":"auth_token","value":"tok_arr"},{"name":"ct0","value":"ct0_arr"}]`
	a, c, err = ParseSessionCredentials(arrJSON, "", "")
	if err != nil || a != "tok_arr" || c != "ct0_arr" {
		t.Fatalf("cookie array failed: %q %q %v", a, c, err)
	}

	// 3. Plain JSON object
	objJSON := `{"auth_token":"tok_obj","ct0":"ct0_obj"}`
	a, c, err = ParseSessionCredentials(objJSON, "", "")
	if err != nil || a != "tok_obj" || c != "ct0_obj" {
		t.Fatalf("json object failed: %q %q %v", a, c, err)
	}

	// 4. Netscape cookies.txt
	netscape := "# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t1999999999\tauth_token\ttok_net\n.x.com\tTRUE\t/\tTRUE\t1999999999\tct0\tct0_net\n"
	a, c, err = ParseSessionCredentials(netscape, "", "")
	if err != nil || a != "tok_net" || c != "ct0_net" {
		t.Fatalf("netscape failed: %q %q %v", a, c, err)
	}

	// 5. Copy as cURL
	curl := `curl 'https://x.com/i/api/graphql/abc/Bookmarks' -H 'x-csrf-token: ct0_curl' -H 'cookie: guest_id=1; auth_token=tok_curl; lang=en'`
	a, c, err = ParseSessionCredentials(curl, "", "")
	if err != nil || a != "tok_curl" || c != "ct0_curl" {
		t.Fatalf("curl failed: %q %q %v", a, c, err)
	}
}

func makeGraphQLTweetEntry(tweetID, handle, text string, media []map[string]any) map[string]any {
	return map[string]any{
		"entryId": "tweet-" + tweetID,
		"content": map[string]any{
			"itemContent": map[string]any{
				"tweet_results": map[string]any{
					"result": map[string]any{
						"rest_id": tweetID,
						"core": map[string]any{
							"user_results": map[string]any{
								"result": map[string]any{
									"legacy": map[string]any{
										"screen_name": handle,
										"name":        handle + " Name",
									},
								},
							},
						},
						"legacy": map[string]any{
							"id_str":     tweetID,
							"full_text":  text,
							"created_at": "Sun Dec 13 00:00:00 +0000 2026",
							"extended_entities": map[string]any{
								"media": media,
							},
						},
					},
				},
			},
		},
	}
}

func TestVerifySessionScanAnd5DuplicateStop(t *testing.T) {
	ctx := context.Background()
	db, store, comicRepo, imageRepo := setupXSyncTestEnv(t)

	var scanRound atomic.Int32
	var page2CalledOnRound2 atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/verify":
			if !strings.Contains(r.Header.Get("Cookie"), "auth_token=good_tok") || r.Header.Get("x-csrf-token") != "good_ct0" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id_str":      "999001",
				"screen_name": "stephen_x",
				"name":        "Stephen",
			})
		case r.URL.Path == "/home":
			_, _ = w.Write([]byte(`<html><script src="https://abs.twimg.com/responsive-web/client-web/main.test.js"></script></html>`))
		case strings.Contains(r.URL.Path, "/graphql/") && strings.HasSuffix(r.URL.Path, "/Bookmarks"):
			varsRaw := r.URL.Query().Get("variables")
			var vars map[string]any
			_ = json.Unmarshal([]byte(varsRaw), &vars)
			cursor, _ := vars["cursor"].(string)

			if scanRound.Load() == 1 {
				if cursor == "" {
					entries := []any{
						makeGraphQLTweetEntry("1005", "alice", "Long documentary video", []map[string]any{
							{
								"media_key":       "mk_1005",
								"type":            "video",
								"media_url_https": "https://pbs.twimg.com/ext_tw_video_thumb/1005.jpg",
								"original_info":   map[string]any{"width": 1920, "height": 1080},
								"video_info": map[string]any{
									"duration_millis": 3900000, // 65 min (> 1 hour)
									"variants": []map[string]any{
										{"bitrate": 832000, "content_type": "video/mp4", "url": "https://video.twimg.com/ext_tw_video/1005/vid/1280x720/a.mp4"},
										{"content_type": "application/x-mpegURL", "url": "https://video.twimg.com/ext_tw_video/1005/pl/a.m3u8"},
									},
								},
							},
						}),
						makeGraphQLTweetEntry("1004", "bob", "Photo post", []map[string]any{
							{
								"media_key":       "mk_1004",
								"type":            "photo",
								"media_url_https": "https://pbs.twimg.com/media/1004.jpg",
								"original_info":   map[string]any{"width": 1200, "height": 1600},
							},
						}),
						// Text-only tweets should be tracked for dedup but NOT inserted into x_catalog_items
						makeGraphQLTweetEntry("1003", "carol", "Text only 3", nil),
						makeGraphQLTweetEntry("1002", "carol", "Text only 2", nil),
						makeGraphQLTweetEntry("1001", "carol", "Text only 1", nil),
						map[string]any{"entryId": "cursor-bottom-1", "content": map[string]any{"cursorType": "Bottom", "value": "CUR_P2"}},
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"instructions": []any{map[string]any{"entries": entries}}}})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"instructions": []any{}}})
				return
			}

			// Round 2: 1 new tweet (1006), followed by 5 duplicates (1005..1001) + cursor to page 2
			if cursor == "CUR_P2" {
				page2CalledOnRound2.Store(true)
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			entries := []any{
				makeGraphQLTweetEntry("1006", "dave", "Brand new clip", []map[string]any{
					{
						"media_key":       "mk_1006",
						"type":            "video",
						"media_url_https": "https://pbs.twimg.com/ext_tw_video_thumb/1006.jpg",
						"original_info":   map[string]any{"width": 720, "height": 1280},
						"video_info": map[string]any{
							"duration_millis": 15000,
							"variants": []map[string]any{
								{"bitrate": 2176000, "content_type": "video/mp4", "url": "https://video.twimg.com/ext_tw_video/1006/vid/720x1280/b.mp4"},
							},
						},
					},
				}),
				makeGraphQLTweetEntry("1005", "alice", "dup1", nil),
				makeGraphQLTweetEntry("1004", "bob", "dup2", nil),
				makeGraphQLTweetEntry("1003", "carol", "dup3", nil),
				makeGraphQLTweetEntry("1002", "carol", "dup4", nil),
				makeGraphQLTweetEntry("1001", "carol", "dup5", nil),
				map[string]any{"entryId": "cursor-bottom-1", "content": map[string]any{"cursorType": "Bottom", "value": "CUR_P2"}},
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"instructions": []any{map[string]any{"entries": entries}}}})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"instructions": []any{}}})
		}
	}))
	defer srv.Close()

	svc := NewService(db, store, comicRepo, imageRepo, Options{
		WebBaseURL:     srv.URL,
		VerifyCredsURL: srv.URL + "/verify",
		GraphQLBaseURL: srv.URL + "/graphql",
	}, nil)
	if err := svc.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer svc.Stop()

	st, err := svc.ImportSession(ctx, SessionImportRequest{AuthToken: "good_tok", CT0: "good_ct0"})
	if err != nil {
		t.Fatalf("ImportSession failed: %v", err)
	}
	if !st.SessionValid || st.AccountHandle != "stephen_x" {
		t.Fatalf("unexpected session status: %+v", st)
	}

	// Scan Round 1
	scanRound.Store(1)
	job1, err := svc.StartScan(ctx, ScanRequest{Source: SourceBookmarks})
	if err != nil {
		t.Fatalf("StartScan 1 failed: %v", err)
	}
	waitForJobDone(t, ctx, svc, job1.ID)

	cat1, err := svc.ListCatalog(ctx, CatalogFilter{MediaType: "all", Page: 1, Limit: 20})
	if err != nil {
		t.Fatal(err)
	}
	if cat1.Counts.Videos != 1 || cat1.Counts.Photos != 1 || cat1.Counts.LongVideos != 1 || cat1.Counts.Total != 2 {
		t.Fatalf("expected 1 long video + 1 photo (text-only ignored), got %+v", cat1.Counts)
	}

	// Scan Round 2 -> stops after 5 consecutive duplicates and never requests page 2
	scanRound.Store(2)
	job2, err := svc.StartScan(ctx, ScanRequest{Source: SourceBookmarks, StopAfterDuplicates: 5})
	if err != nil {
		t.Fatalf("StartScan 2 failed: %v", err)
	}
	done2 := waitForJobDone(t, ctx, svc, job2.ID)
	if page2CalledOnRound2.Load() {
		t.Fatal("expected scan to stop after 5 consecutive duplicates without fetching page 2")
	}
	if done2.SkippedItems != 5 || done2.ImportedItems != 1 {
		t.Fatalf("expected +1 new and 5 skipped duplicates, got %+v", done2)
	}
}

func TestImportCatalogJSONKeepsLikesForExistingBookmark(t *testing.T) {
	ctx := context.Background()
	db, store, comicRepo, imageRepo := setupXSyncTestEnv(t)
	svc := NewService(db, store, comicRepo, imageRepo, Options{}, nil)
	payload := `[{"tweet_id":"2001","media_key":"photo-1","source":"%s","media_type":"photo","media_url":"https://pbs.twimg.com/media/test.jpg"}]`

	for _, source := range []string{SourceBookmarks, SourceLikes} {
		if _, err := svc.ImportCatalogJSON(ctx, fmt.Sprintf(payload, source)); err != nil {
			t.Fatal(err)
		}
	}
	for _, source := range []string{SourceBookmarks, SourceLikes} {
		catalog, err := svc.ListCatalog(ctx, CatalogFilter{Source: source})
		if err != nil || len(catalog.Items) != 1 || catalog.Counts.Total != 1 {
			t.Fatalf("expected the same single catalog item under %s, got %+v (err=%v)", source, catalog, err)
		}
	}
}

func TestImportCatalogJSONReportsWriteFailure(t *testing.T) {
	ctx := context.Background()
	db, store, comicRepo, imageRepo := setupXSyncTestEnv(t)
	svc := NewService(db, store, comicRepo, imageRepo, Options{}, nil)
	_, err := db.SQL.ExecContext(ctx, `CREATE TRIGGER reject_catalog_insert BEFORE INSERT ON x_catalog_items
		BEGIN SELECT RAISE(ABORT, 'catalog write failed'); END`)
	if err != nil {
		t.Fatal(err)
	}
	payload := `[{"tweet_id":"2001","media_key":"photo-1","source":"likes","media_type":"photo","media_url":"https://pbs.twimg.com/media/test.jpg"}]`
	if _, err := svc.ImportCatalogJSON(ctx, payload); err == nil || !strings.Contains(err.Error(), "catalog write failed") {
		t.Fatalf("expected catalog write failure, got %v", err)
	}
	seen, err := svc.hasScannedTweet(ctx, SourceLikes, "2001")
	if err != nil || seen {
		t.Fatalf("expected failed item to remain unscanned, got %v (err=%v)", seen, err)
	}
}

func TestImportCatalogJSONAndLinkVideoPlayback(t *testing.T) {
	ctx := context.Background()
	db, store, comicRepo, imageRepo := setupXSyncTestEnv(t)
	svc := NewService(db, store, comicRepo, imageRepo, Options{}, nil)

	payload := `{
	  "version": 1,
	  "items": [
	    {
	      "tweet_id": "2001",
	      "media_key": "mk_2001",
	      "source": "likes",
	      "author_handle": "x_creator",
	      "title": "@x_creator — Two Hour Stream",
	      "tweet_text": "Two Hour Stream",
	      "media_type": "video",
	      "duration_ms": 7200000,
	      "width": 1920,
	      "height": 1080,
	      "thumbnail_url": "https://pbs.twimg.com/ext_tw_video_thumb/2001.jpg",
	      "media_url": "https://video.twimg.com/ext_tw_video/2001/vid/1280x720/stream.mp4"
	    },
	    {
	      "tweet_id": "2002",
	      "media_key": "mk_2002",
	      "source": "bookmarks",
	      "author_handle": "x_artist",
	      "title": "Art Piece",
	      "media_type": "photo",
	      "width": 1080,
	      "height": 1350,
	      "thumbnail_url": "https://pbs.twimg.com/media/2002.jpg",
	      "media_url": "https://pbs.twimg.com/media/2002.jpg?name=orig"
	    }
	  ]
	}`

	res, err := svc.ImportCatalogJSON(ctx, payload)
	if err != nil {
		t.Fatalf("ImportCatalogJSON failed: %v", err)
	}
	if res.Imported != 2 || res.Total != 2 {
		t.Fatalf("unexpected import result: %+v", res)
	}

	catVideos, err := svc.ListCatalog(ctx, CatalogFilter{MediaType: "video", LongOnly: true})
	if err != nil || len(catVideos.Items) != 1 || !catVideos.Items[0].IsLongVideo {
		t.Fatalf("expected 1 long video, got %+v (err=%v)", catVideos, err)
	}

	mediaID, watchType, err := svc.LinkCatalogVideo(ctx, catVideos.Items[0].ID)
	if err != nil || mediaID == "" || watchType != "video" {
		t.Fatalf("LinkCatalogVideo failed: id=%q type=%q err=%v", mediaID, watchType, err)
	}

	// Verify playback descriptor & stream target succeed with ZERO local disk file
	mRepo := media.NewRepository(db)
	pbSvc := playback.NewService(db, store, mRepo, 95.0)
	desc, err := pbSvc.GetPlaybackDescriptor(ctx, mediaID)
	if err != nil || len(desc.AvailableVariants) != 1 || !desc.Compatibility.DirectPlay {
		t.Fatalf("expected external playback descriptor, got %+v (err=%v)", desc, err)
	}
	if desc.AvailableVariants[0].DirectURL != "https://video.twimg.com/ext_tw_video/2001/vid/1280x720/stream.mp4" {
		t.Fatalf("expected direct_url on external playback descriptor, got %+v", desc.AvailableVariants[0])
	}
	target, err := pbSvc.ResolveStreamTarget(ctx, mediaID, "original")
	if err != nil || target.ExternalURL != "https://video.twimg.com/ext_tw_video/2001/vid/1280x720/stream.mp4" {
		t.Fatalf("expected external stream URL, got %+v (err=%v)", target, err)
	}

	// Bulk link another video & bulk delete photo
	_, err = svc.ImportCatalogJSON(ctx, `[{"tweet_id":"2003","media_key":"mk_2003","media_type":"video","media_url":"https://video.twimg.com/ext_tw_video/2003/vid/a.mp4","duration_ms":30000}]`)
	if err != nil {
		t.Fatal(err)
	}
	bulkRes, err := svc.LinkCatalogVideosBulk(ctx, CatalogBulkLinkRequest{AllListed: true})
	if err != nil || bulkRes.Linked != 1 {
		t.Fatalf("expected 1 bulk-linked video, got %+v (err=%v)", bulkRes, err)
	}
	catPhotos, _ := svc.ListCatalog(ctx, CatalogFilter{MediaType: "photo"})
	delCount, err := svc.DeleteCatalogItemsBulk(ctx, []string{catPhotos.Items[0].ID})
	if err != nil || delCount != 1 {
		t.Fatalf("expected 1 bulk-deleted photo, got %d (err=%v)", delCount, err)
	}

	// Re-importing the same JSON skips duplicates cleanly and preserves existing linked status
	reimportRes, err := svc.ImportCatalogJSON(ctx, payload)
	if err != nil {
		t.Fatalf("re-import ImportCatalogJSON failed: %v", err)
	}
	if reimportRes.Imported != 1 || reimportRes.Skipped != 1 {
		t.Fatalf("expected 1 re-added deleted photo + 1 skipped existing video, got %+v", reimportRes)
	}
	catAgain, _ := svc.ListCatalog(ctx, CatalogFilter{MediaType: "video", LongOnly: true})
	if len(catAgain.Items) != 1 || catAgain.Items[0].Status != "linked" {
		t.Fatalf("expected duplicate video to retain linked status, got %+v", catAgain.Items)
	}

	// Job stats, filtered listing, and ClearFinishedJobs
	jQueued, err := svc.createJob(ctx, "catalog_download")
	if err != nil {
		t.Fatal(err)
	}
	jDone, err := svc.createJob(ctx, "catalog_download")
	if err != nil {
		t.Fatal(err)
	}
	svc.finishJob(ctx, jDone.ID, JobStatusCompleted, 3, 2, 1, 0, "")

	jStats, err := svc.GetJobStats(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if jStats.Queued != 1 || jStats.Total != 2 {
		t.Fatalf("unexpected GetJobStats: %+v", jStats)
	}
	onlyQueued, err := svc.ListJobsFiltered(ctx, 10, "queued")
	if err != nil || len(onlyQueued) != 1 || onlyQueued[0].ID != jQueued.ID {
		t.Fatalf("unexpected queued jobs: %+v (err=%v)", onlyQueued, err)
	}
	cleared, err := svc.ClearFinishedJobs(ctx)
	if err != nil || cleared != 1 {
		t.Fatalf("expected 1 finished job cleared, got %d (err=%v)", cleared, err)
	}
}

func waitForJobDone(t *testing.T, ctx context.Context, svc *Service, jobID string) SyncJob {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		j, err := svc.GetJob(ctx, jobID)
		if err != nil {
			t.Fatal(err)
		}
		if j.Status != JobStatusQueued && j.Status != JobStatusRunning {
			return j
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for job %s (check logs)", fmt.Sprint(jobID))
	return SyncJob{}
}
