# Storage & Resumable Upload

## 1. Filesystem layout

Đường dẫn production phải được cấu hình. Ví dụ:

```text
/srv/mediavault/
├── library/          # original video và optional variants
├── staging/          # upload chưa finalize
├── thumbnails/       # poster WebP/JPEG có thể tái tạo
├── database/         # SQLite và WAL files
├── backups/          # backup local ngắn hạn nếu còn dung lượng
└── logs/             # chỉ khi không dùng stdout/journald
```

`library/` và `staging/` phải nằm trên cùng filesystem nếu dùng atomic rename. Database không đặt trên SMB/NFS. Không lưu media trong Docker overlay layer.

## 2. Upload model

MVP dùng resumable sequential-chunk upload với một file staging duy nhất cho mỗi upload session:

- `POST /api/v1/uploads` tạo session, trả upload ID, max size, chunk size và offset=0.
- `PATCH /api/v1/uploads/{id}` gửi bytes tiếp theo với `Upload-Offset` hoặc contract tương đương.
- Server chỉ chấp nhận offset đúng với offset hiện tại để ghi append tuần tự; không hỗ trợ ghi chunk ngẫu nhiên/out-of-order trong MVP.
- `GET /api/v1/uploads/{id}` trả offset đã lưu để resume.
- `POST /api/v1/uploads/{id}/complete` xác minh kích thước/checksum và finalize.
- `DELETE /api/v1/uploads/{id}` hủy session, chỉ xóa file staging thuộc đúng session.

Có thể chọn triển khai tus-compatible nếu agent chứng minh thư viện phù hợp, nhưng không cần thêm service riêng.

## 3. Chunk policy

- Default chunk target: 8 MiB; có thể cấu hình 8–16 MiB sau test.
- Một upload lớn đồng thời ở MVP.
- Stream request body trực tiếp xuống file bằng buffer hữu hạn.
- Không đọc toàn bộ file/chunk lớn vào RAM.
- Sau mỗi chunk, cập nhật offset có transaction ngắn.
- Xử lý crash: khi khởi động, đối chiếu file size với DB offset; chỉ tự động reconcile khi xác định không có request đang ghi.
- Không fsync mỗi 64 KiB; chọn flush/fsync strategy sau benchmark và nêu durability trade-off.

## 4. Finalization

1. Check expected size.
2. Verify checksum theo algorithm đã thống nhất (SHA-256 cho upload verify là lựa chọn MVP).
3. Probe metadata.
4. Chốt storage key do server sinh.
5. Rename staging file atomically sang library nếu cùng filesystem.
6. Commit DB state; nếu DB commit lỗi sau rename, recovery job phải reconcile orphan file.
7. Enqueue metadata/thumbnail jobs.

Không công bố media `ready` khi file chưa finalize bền vững. Dùng saga/reconciliation cho crash ở giữa rename và DB commit.

## 5. Filename and path safety

- Tên file gốc chỉ là metadata.
- Storage key chỉ gồm ID và extension đã validate.
- Không dùng `filepath.Join(root, userFilename)` mà không sanitize/containment-check.
- Từ chối path traversal, symlink escape và absolute path.
- Không follow symlink trong library scan mặc định.
- MIME từ browser chỉ là hint; kiểm tra file signature/probe.

## 6. Disk capacity policy

- Kiểm tra free space trước khi tạo session và trước finalize.
- Chừa dung lượng an toàn; ngưỡng low-space cảnh báo cấu hình được, mặc định bắt đầu cảnh báo ở mức 15% free hoặc 10 GiB (lấy ngưỡng cao hơn), nhưng phải cho phép cấu hình.
- Không tự động xóa video cũ để giải phóng dung lượng.
- Dọn staging expired theo TTL sau khi reconcile.
- Thumbnails và cache có thể tái tạo; media gốc không được xem là cache.

## 7. Download/backup

Backup phải tách:
- SQLite consistent backup.
- Config/secret backup mã hóa.
- Media originals backup riêng (không tự động giả định cùng ổ là backup).
- Thumbnails có thể regenerate nhưng có thể backup nếu chi phí tạo lại lớn.

## 8. Upload error cases

- Client mất mạng: giữ session và offset.
- Client gửi sai offset: trả conflict và offset hiện tại.
- Disk full: dừng ghi, không finalize; giữ trạng thái có thể recovery.
- Checksum sai: không công bố media; cho retry hoặc hủy.
- Trùng tên: không overwrite; storage key khác, title có thể giống.
- Upload trùng nội dung: chỉ cảnh báo/duplicate detection ở phase sau; không tự xóa.
