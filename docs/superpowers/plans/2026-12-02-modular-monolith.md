# Refactor T01–T09 thành Modular Monolith

Spec: `../specs/2026-12-02-modular-monolith-design.md`. Thực hiện inline theo yêu cầu người dùng. **Điều chỉnh phạm vi: chỉ làm Task 1 (tương ứng bước 1–2 trong cuộc trao đổi); Task 2–6 hoãn, chưa được triển khai.** Không push trong đợt này khi chưa có yêu cầu.

## Task 1 — Hợp đồng kiến trúc và nền tảng
- [x] Ghi thiết kế ranh giới, graph phụ thuộc và nguyên tắc một transaction/một connection, giữ isolation/locks/cleanup hiện hành.
- [x] Thêm danh mục module và boundary checker có unit test bắt import ngược tầng, SQL, cấu hình môi trường và deep import; tích hợp vào lint.
- [x] Tách factory nối phụ thuộc mặc định hiện hành vào `src/server/composition`, giữ dependency injection và khởi tạo lazy.
- [x] Nghiệm thu nền tảng: unit 102/102, integration 155/155, E2E desktop/mobile 22/22, typecheck/lint/format/build đạt; review đã sửa hai lỗ hổng checker (SQL template và import vòng qua public barrel).
- Không tách repository hoặc đổi transaction ở bước nền tảng; hợp đồng phiên làm việc cụ thể được viết khi chuyển từng module sau này.

## Task 2 — Academic (T07–T08) — Hoãn
- [ ] Chuyển engine thuần vào domain; tách truy vấn hồ sơ/quy tắc/check/citation vào PostgreSQL adapter và port có kiểu.
- [ ] Tách hợp đồng explainer khỏi triển khai HTTP; nối các phụ thuộc từ composition root, giữ lưu trước AI/fallback.
- Verification: 18 oracle, unit, focused academic integration, typecheck.

## Task 3 — Knowledge (T04–T05) — Hoãn
- [ ] Tách truy vấn quản lý tài liệu/index/retrieval thành adapter; giữ khóa, manifest, cleanup và timeout.
- [ ] Tách port storage/embedding/vector khỏi implementation; công khai giao diện truy xuất và đọc nguồn dùng chung.
- Verification: focused knowledge integration, unit, typecheck.

## Task 4 — Chat (T06) — Hoãn
- [ ] Tách repository hội thoại/turn/message; gọi Knowledge qua API công khai và generation qua port.
- [ ] Cung cấp giao diện đọc tin nhắn/citation được chọn để Tickets dùng từ hạ tầng trong cùng transaction.
- Verification: chat integration, unit, typecheck.

## Task 5 — Tickets (T09) — Hoãn
- [ ] Tách repository/AI port, dùng giao diện đọc Chat/Knowledge và giữ transaction phiên ghi.
- [ ] Giữ revision, redaction, privacy và sửa lỗi text-only nguồn bị ẩn.
- Verification: ticket integration, desktop/mobile E2E, typecheck.

## Task 6 — Identity, tài liệu và nghiệm thu — Hoãn
- [ ] Tách truy cập phiên/users khỏi nghiệp vụ, OIDC/HTTP ở adapter, nối dependency ở composition root.
- [ ] Cập nhật mọi caller/script/test, dọn đường dẫn tương thích không còn dùng; bật kiểm tra boundary toàn bộ module.
- [ ] Ghi tài liệu và trạng thái mới riêng, không sửa migration/lịch sử nghiệm thu.
- Verification: `npm test`, `npm run test:integration`, `npm run test:e2e`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`; fresh review toàn thay đổi.

## Review focus

Giữ cùng connection cho khóa/transaction; giữ giải phóng trước AI; source revocation trong lúc AI và khi đọc; bất biến học vụ/oracle; session claim/logout race; dependency injection không khởi tạo gateway thật trong test. Các kiểm thử tích hợp hiện có phải tiếp tục chạy với PostgreSQL thật.
