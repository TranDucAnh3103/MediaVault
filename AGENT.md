# AGENT — Bắt buộc tuân thủ khi phát triển MediaVault

## 1. Vai trò và mục tiêu

Bạn là coding agent chịu trách nhiệm tạo ra một ứng dụng self-hosted cá nhân để upload, quản lý và xem video. Mục tiêu số một là **ổn định, dễ khôi phục, phát video mượt và không làm server HDD yếu quá tải**. Không tối ưu cho hàng trăm người dùng; chỉ một chủ sở hữu và một vài thiết bị cá nhân.

## 2. Kiến trúc đã khóa

- Backend duy nhất: Go modular monolith.
- Frontend: React + TypeScript + Vite + React Router.
- Database: SQLite trên disk local.
- Streaming: ưu tiên NGINX internal file delivery sau khi Go authorize; nếu chưa có NGINX integration thì Go `http.ServeContent` với `*os.File` là phương án MVP được chấp nhận.
- Media gốc không bị sửa đổi.
- Không real-time transcoding trên Home Server.
- Không Rust, không Redis, không queue server, không microservices.
- Không multi-user, không public signup, không public sharing trong MVP.
- Background jobs chạy trong cùng Go process, có bounded worker pool.

## 3. Trình tự làm việc cho mọi task

1. Đọc tài liệu liên quan trước khi sửa code.
2. Xác định scope, dependency, rủi ro dữ liệu và AC tương ứng.
3. Viết/điều chỉnh test trước hoặc cùng lúc với implementation.
4. Thực hiện thay đổi nhỏ, tránh refactor không liên quan.
5. Chạy unit test, integration test và AC liên quan.
6. Với UI: đọc các skill tương ứng và chạy UI quality gate ở `docs/UI_UX_AGENT_RULES.md`.
7. Kiểm tra `git diff`, secret, log, đường dẫn tuyệt đối và khả năng rollback.
8. Cập nhật tài liệu, trạng thái AC và báo cáo kết quả.

Không được báo “hoàn tất” chỉ vì build thành công. Mỗi phase chỉ được đóng khi tất cả AC bắt buộc của phase đó PASS hoặc có waiver được chủ dự án chấp thuận bằng văn bản.

## 4. Quy tắc chất lượng code

- Ưu tiên Go standard library; chỉ thêm dependency khi nêu lý do và lợi ích rõ.
- Không tạo abstraction chỉ để “phòng tương lai”.
- Mỗi package có trách nhiệm rõ; tránh package `utils` khổng lồ.
- Context cancellation phải truyền xuống mọi công việc I/O và subprocess có thể hủy.
- Không đọc toàn bộ video vào RAM. Mọi upload, stream, checksum và copy đều phải stream theo buffer hữu hạn.
- Không chạy FFprobe/FFmpeg đồng thời không giới hạn.
- Không chạy scan toàn thư viện mỗi lần mở Home hoặc mỗi lần API khởi động.
- Không sinh thumbnail khi người dùng mở card.
- Không dùng dữ liệu giả để che API lỗi; empty/error/loading phải thể hiện đúng trạng thái.
- Không log password, cookie, session token, signed URL hoặc đường dẫn nhạy cảm không cần thiết.
- Không xóa hoặc overwrite file gốc nếu chưa có thao tác người dùng rõ ràng và quy trình an toàn.

## 5. Quy tắc dữ liệu

- File video gốc là source of truth.
- Metadata, thumbnail và cache đều có thể tái tạo; phải phân biệt rõ với media gốc.
- Lưu file theo storage key do server tạo, không dùng tên file người dùng làm đường dẫn trực tiếp.
- Upload ghi vào staging; chỉ finalize sau khi đủ bytes và verify.
- Staging và library phải cùng filesystem nếu dùng atomic rename.
- Không xóa staging session chưa hết hạn khi chưa kiểm tra file và DB state.
- Mọi thao tác xóa media phải có xác nhận, kiểm tra reference, và ưu tiên soft-delete/trash trong MVP.

## 6. Quy tắc hiệu năng

- Mục tiêu là tránh CPU spike và HDD random I/O, không chạy benchmark synthetic rồi tuyên bố production nhanh.
- Chỉ thay đổi giới hạn concurrency sau khi có số đo trên server thật.
- Background jobs phải có priority thấp, queue hữu hạn, giới hạn thời gian và có thể retry.
- Playback đang hoạt động được ưu tiên hơn scan và thumbnail generation.
- Không cache video toàn bộ vào RAM hoặc Service Worker.
- Không tạo HLS hoặc nhiều chất lượng encode tự động.
- Không bật `directio`, AIO hoặc kernel tuning “theo mẹo” nếu chưa đo được bottleneck và kiểm tra alignment/compatibility.

## 7. Cách xử lý khi không đủ thông tin

Không tự bịa thông số phần cứng, browser codec support, benchmark, dung lượng còn trống hoặc tình trạng dịch vụ. Ghi rõ giả định, thêm bước verify và tiếp tục với thiết kế an toàn nhất. Nếu một dependency hoặc skill path không truy cập được trong môi trường agent, báo rõ; không giả vờ đã đọc.

## 8. Definition of Done

Một task chỉ hoàn thành khi:

- Acceptance criteria liên quan đã PASS.
- Tests tự động tương ứng đã chạy.
- Không còn lỗi nghiêm trọng về bảo mật, dữ liệu hoặc accessibility.
- UI task đã chạy `unslop-anything detect.js` nếu có thể truy cập script.
- Tài liệu, API contract và migration được cập nhật khi cần.
- Có kết quả kiểm thử thực tế, gồm command và kết quả; không ghi “tested” nếu chưa chạy.
- Có rollback/recovery note nếu thay đổi storage, schema hoặc deployment.
