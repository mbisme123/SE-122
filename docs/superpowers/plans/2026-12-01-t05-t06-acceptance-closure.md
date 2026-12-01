# T05.7/T06 Acceptance Evidence Closure

**Goal:** Bổ sung bằng chứng còn thiếu và đồng bộ trạng thái nghiệm thu với cấu hình OpenAI hiện hành.

**Approach:** Giữ nguyên hợp đồng ứng dụng. Mở rộng E2E hiện có cho bấm lặp, mất phản hồi và lỗi provider; thêm chế độ gây lỗi sau index cho smoke tri thức, kiểm chứng cleanup trên DB/Chroma/private storage. Chỉ dùng dữ liệu public giả lập và tài nguyên riêng có ownership.

- [x] T05.7: E2E kiểm tra mutation đang chờ bị khóa; mất phản hồi sau commit không nhân đôi revision; lỗi phụ thuộc hiện an toàn và có thể phục hồi.
- [x] Smoke: test chế độ `--confirm-live-openai --fail-after-index`, xác minh cleanup sau khi đã tạo tài nguyên và vector. Chạy lỗi có kiểm soát rồi smoke live thành công trên bản mã cuối.
- [x] T06/M1: bổ sung E2E lỗi generation, giữ các nhánh thiếu nguồn, có nguồn, phân quyền và thu hồi; ghi nhận đây là demo tự động qua fixture, không giả danh demo có người nghiệm thu.
- [x] Chạy unit/integration/E2E/typecheck/lint/format/build; ghi số liệu và JSON smoke đã loại bí mật vào evidence.
- [x] Đồng bộ README, runbook, kế hoạch và checklist; chỉ đánh dấu từng mục khi có bằng chứng. Tách M1 tự động khỏi xác nhận demo thủ công nếu chưa có.
