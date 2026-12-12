# UI/UX Agent Rules — Bắt buộc

## 1. Entry points phải đọc trước khi làm UI

Rule hiến pháp:

- `C:\Users\trand\.gemini\config\rules\ui-ux-design-auto.md`

Skill tổng hợp quy trình 6 bước:

- `C:\Users\trand\.gemini\config\skills\ui-ux-craft-master\SKILL.md`

Agent phải mở và đọc từ workstation nếu những path này có sẵn. Không được tuyên bố đã đọc nếu môi trường hiện tại không truy cập được.

## 2. Thứ tự ưu tiên khi xung đột

1. `DESIGN_SYSTEM.md` / `DESIGN.md` / `AGENTS.md` / brand tokens sẵn có của dự án.
2. Chuẩn nền tảng: Google modern-web-guidance, WCAG AA, Core Web Vitals, iOS HIG / Material 3.
3. Sàn an toàn và chống AI slop: unslop-anything + impeccable.
4. Định hướng thị giác: impeccable + ui-ux-pro-max.
5. Ngôn ngữ chuyển động: animate-ui.

Không tự đổi palette, brand, font hoặc surface style nếu dự án đã có design system mà task không yêu cầu.

## 3. Mười nguyên tắc bất biến

1. Contrast: text >= 4.5:1; large text và icon >= 3:1, cho cả light/dark mode.
2. Hit target: >= 44×44 px primary web; >= 24×24 px secondary; tôn trọng 44pt iOS và 48dp Android.
3. Semantic interaction: dùng button/a/dialog thật; focus ring; Tab order; aria-label cho icon-only; Enter phải an toàn với IME.
4. Responsive/zoom: không tràn/cắt chữ ở 320–1920 px hoặc zoom 200%; không chặn pinch-to-zoom.
5. States: hover (chỉ hover device), focus-visible, pressed, disabled, loading, empty, error có nguyên nhân/cách khắc phục, offline.
6. Zero AI slop: không gradient tím/indigo rập khuôn, gradient text, glow halo, nested cards, eyebrow/kicker label trên heading, icon trong ô vuông tô màu, emoji thay icon, chấm trạng thái vô nghĩa.
7. Semantic color: accent <= 10%; không dùng màu làm tín hiệu duy nhất.
8. Motion: chỉ animate transform/opacity/filter có chủ đích; tránh `transition-all`, hover-scale, decorative pulse, entrance-everywhere; tôn trọng `prefers-reduced-motion`.
9. Data honesty: không fake số liệu/testimonial, không `setTimeout` giả loading, không nuốt API error thành mock.
10. Mobile fit: safe area, keyboard không che input, virtualize list dài, giữ gesture native.

## 4. Skill map theo task

- Impeccable: `C:\Users\trand\.gemini\config\skills\impeccable\SKILL.md`
- ui-ux-pro-max: `C:\Users\trand\.gemini\config\skills\ui-ux-pro-max\SKILL.md`
- unslop-anything: `C:\Users\trand\.gemini\config\skills\unslop-anything\SKILL.md`
- animate-ui: `C:\Users\trand\.gemini\config\skills\animate-ui\SKILL.md`
- modern-web-guidance: `C:\Users\trand\.agents\skills\modern-web-guidance\SKILL.md`
- a11y-debugging: `C:\Users\trand\.gemini\config\plugins\chrome-devtools-plugin\skills\a11y-debugging\SKILL.md`
- debug-optimize-lcp: `C:\Users\trand\.gemini\config\plugins\chrome-devtools-plugin\skills\debug-optimize-lcp\SKILL.md`
- chrome-devtools: `C:\Users\trand\.gemini\config\plugins\chrome-devtools-plugin\skills\chrome-devtools\SKILL.md`
- webapp-testing: `C:\Users\trand\.gemini\config\skills\webapp-testing\SKILL.md`
- generative_ui: `C:\Users\trand\.gemini\antigravity\builtin\skills\generative_ui\SKILL.md`
- building-data-apps: `C:\Users\trand\.gemini\config\plugins\data-agent-kit-plugin\skills\building-data-apps\SKILL.md`
- compose-preview: `C:\Users\trand\.gemini\config\plugins\android-cli-plugin\skills\compose-preview\SKILL.md`
- threejs group: `C:\Users\trand\.gemini\config\skills\threejs-*\SKILL.md`

Chỉ đọc skill liên quan task; không đọc tất cả skill không cần thiết. Với website React PWA, ưu tiên impeccable, ui-ux-pro-max, unslop-anything, modern-web-guidance, a11y-debugging, debug-optimize-lcp, chrome-devtools và webapp-testing theo tác vụ.

## 5. UI quality gate bắt buộc

Sau mọi thay đổi UI (trừ read-only PR review), phải chạy:

```powershell
node "C:\Users\trand\.gemini\config\skills\unslop-anything\scripts\detect.js" <changed_ui_files> --platform web --json
```

- Thay `<changed_ui_files>` bằng danh sách file thực sự thay đổi.
- Đọc JSON output; sửa các lỗi xác nhận được.
- Chạy lại đến khi không còn lỗi actionable.
- Lưu output/summary vào báo cáo phase hoặc CI artifact.
- Nếu path/script không tồn tại trong môi trường agent, ghi rõ blocker và không giả vờ gate đã PASS; đề xuất cách cấp script hoặc chạy trên workstation.

## 6. Media UI patterns

- Library list phải pagination/virtualization khi dài.
- Thumbnail có kích thước/aspect ratio ổn định; lazy-load ảnh ngoài viewport.
- Poster pending/error dùng placeholder trung thực.
- Player phải có loading, buffering, unsupported, network error, file missing và retry states.
- Upload phải có progress theo bytes thật, pause/cancel/retry rõ; không fake progress.
- Không tự động preload video hoặc nhiều poster không cần thiết.
- Hỗ trợ keyboard player controls nhưng không cướp phím khi focus đang ở input.
- Mobile player tôn trọng safe-area và landscape/fullscreen behavior.
