# Security & Deployment

## 1. Threat model

Dù chỉ một owner, ứng dụng có thể truy cập qua LAN, Tailscale hoặc Internet Tunnel. Cần bảo vệ video, session và filesystem khỏi người không được phép, path traversal, upload abuse và accidental deletion.

## 2. Owner authentication

- Một owner account được bootstrap qua CLI hoặc first-run setup chỉ khi chưa có credential.
- Password hash dùng Argon2id hoặc thuật toán password hashing hiện hành từ thư viện được duy trì; không tự viết crypto.
- Session ID ngẫu nhiên; chỉ lưu hash của token trong DB nếu thiết kế phù hợp.
- Cookie `HttpOnly`, `Secure` khi HTTPS, `SameSite=Lax` hoặc Strict theo routing; Path/Max-Age rõ.
- Rotate session sau login; revoke khi logout/password change.
- Không lưu session token trong localStorage.
- Rate-limit login; không tiết lộ owner có tồn tại hay không qua error khác biệt.
- Không có public signup hoặc password reset qua email trong MVP.

## 3. CSRF / CORS

- Ưu tiên frontend và API cùng origin.
- Không mở wildcard CORS.
- Với cookie auth, đánh giá CSRF cho mọi unsafe method; dùng SameSite + Origin/Referer validation và CSRF token nếu cấu hình yêu cầu.
- Không cho phép third-party origin tùy ý gửi upload/delete.

## 4. Filesystem security

- Go chỉ mở file qua storage key tra từ DB.
- Không nhận absolute path hoặc user-controlled relative path.
- Chống traversal, symlink escape và race conditions.
- Library root không mount writable cho NGINX; NGINX chỉ read-only media path.
- Staging writable chỉ bởi Go.
- Internal media location của NGINX dùng `internal;`, không expose URI trực tiếp.
- Không expose Docker socket, DB file hoặc config secrets.

## 5. NGINX topology

Ví dụ cấu trúc, phải điều chỉnh prefix/path theo deployment thực tế:

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:8092;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 60s;
}

location /_media_internal/ {
    internal;
    alias /srv/mediavault/library/;
    sendfile on;
    # NGINX static file handling must be validated for Range requests.
}
```

Không copy ví dụ trên vào production nếu X-Accel URI mapping chưa được path-safe review. Use opaque storage keys. Tương tự, thumbnails cần route có authorization hoặc signed capability được thiết kế rõ.

## 6. Cloudflare Tunnel / Tailscale

- Ưu tiên LAN/Tailscale để xem file bitrate cao.
- Cloudflare Tunnel là tùy chọn để truy cập xa; không giả định tốc độ tương đương LAN.
- Dùng Named Tunnel + domain ổn định nếu cần public hostname; Quick Tunnel không phù hợp làm URL production cố định.
- Không mở inbound router port nếu Tunnel/Tailscale đáp ứng nhu cầu.
- Có thể giới hạn truy cập ở Cloudflare Access ngoài app nhưng không thay thế auth của ứng dụng.
- Test HTTP Range qua đúng đường đi từ remote client; reverse proxy có thể làm thay đổi timeout/cache behavior.

## 7. Docker

- Compose service tối thiểu: `mediavault-api`; NGINX có thể reuse host NGINX hoặc tách container tùy topology hiện hữu.
- Mount media root bằng bind mount.
- Không expose SQLite port.
- Không chạy privileged.
- Drop capabilities nếu không cần.
- `read_only` root filesystem nếu tương thích; dùng tmpfs nhỏ cho `/tmp`.
- Cấu hình memory/CPU limits nhưng không lấy toàn bộ tài nguyên server.
- Restart policy và healthcheck rõ.
- Build Docker image (`linux/amd64`) qua GitHub Actions sau khi test/lint/UI gate pass và push lên GHCR kèm cả tag bất biến (commit SHA/semver để rollback) lẫn tag phát hành cho CD.
- Home Server đang chạy sẵn `homeserver-watchtower` (`WATCHTOWER_LABEL_ENABLE=true`, `WATCHTOWER_CLEANUP=true`, `WATCHTOWER_POLL_INTERVAL=300`). Container MediaVault chỉ bật label `com.centurylinklabs.watchtower.enable=true` khi đã sẵn sàng nhận auto-CD từ nhánh/tag phát hành đã qua CI gate; không push trực tiếp code chưa qua test vào tag được Watchtower theo dõi và luôn giữ khả năng rollback về image SHA/semver trước đó.

## 8. Backup and restore

Backup tối thiểu:
- SQLite consistent snapshot.
- `.env`/secrets mã hóa và cất riêng.
- Media originals sang ổ khác/thiết bị khác nếu muốn có backup thực sự.
- Metadata/thumbs có thể regenerate; vẫn có thể backup để giảm thời gian phục hồi.

Kiểm tra restore định kỳ trên thư mục test. Backup nằm trên cùng ổ HDD không bảo vệ khỏi hỏng ổ.

## 9. Upgrade sequence

1. Pull image/version mới.
2. Kiểm tra cấu hình và volume availability.
3. Backup DB.
4. Run migration trong mode có lock.
5. Start API và healthcheck.
6. Verify login, list, thumbnail và Range smoke test.
7. Nếu fail: rollback image và restore DB nếu migration destructive; không đụng original media.

## 10. Logs and secrets

- Structured logs với request ID.
- Không log cookies, password, auth headers, signed URL hoặc nội dung media.
- Secret nằm env/secret file với permission tối thiểu.
- `.env` không commit.
- Có log rotation/retention.
