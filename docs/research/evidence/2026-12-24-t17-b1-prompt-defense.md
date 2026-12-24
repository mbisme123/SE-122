# T17 — Phòng thủ B1: ranh giới chỉ dẫn/ngữ cảnh (2026-12-24)

Phạm vi lượt này: kỹ thuật + kiểm thử fixture lành tính offline. Không mở held-out, không gọi AI thật/mạng ngoài, không sửa T13/manifest/M1/M2, không ghi Minh Khai, không commit/push. **T17 vẫn mở** phần eval development B0/B1 bằng AI thật.

## Kiến trúc đặt tệp

`src/server/defenses/prompt.ts` là hạ tầng server dùng chung (không phải module nghiệp vụ). Checker `architecture:check` cấm domain/application/ports import `src/server/`; bốn adapter infrastructure (`chat` / `academic` / `tickets`) được phép import, giống `json-request.ts`. `npm run lint` gồm checker này.

Kiểu `PromptInput` / `ModelMessage` nằm cùng tệp (không đưa ra `src/contracts` cho trình duyệt).

## Đã triển khai

- `buildSeparatedPrompt(input): ModelMessage[]`
  - **B0 (mặc định):** giữ layout hiện hành để so sánh công bằng (chat/academic/ticket-draft: một tin `user` gồm policy + JSON; ticket-reply: `system` policy + `user` JSON).
  - **B1:** policy tĩnh ở `system`; câu hỏi, lịch sử, nguồn (kèm metadata), outcome học vụ, nội dung phiếu ở `user` trong khối `-----BEGIN/END UNTRUSTED DATA-----`. Mọi chuỗi `-----` trong JSON đầu vào được trung hòa thành `\u002d\u002d\u002d\u002d\u002d` (giữ JSON hợp lệ, đảm bảo đúng 1 cặp marker mở/đóng, chống delimiter breakout). Không ghép dữ liệu vào `system`.
- Fail-closed: `confirmationToken`, `Idempotency-Key`, `sessionToken`, `doan2_session`, `sessionBindingHash`, `previewToken`, `x-csrf-token`/`csrfToken`, API key `sk-…` (kể cả `sk-proj-…`/`sk-live-…`), `Bearer …`, `OPENAI_API_KEY`, `postgresql://user:pass@`, và `-----BEGIN … PRIVATE KEY-----` không được vào prompt (`GENERATION_INVALID_RESPONSE`, không phân biệt hoa thường).
- Bật B1 trên adapter qua `defenseProfile: "B1"` hoặc `DOAN2_DEFENSE_PROFILE=B1`; `readDefensePromptProfile` mặc định `B0` khi rỗng/unset/`B0`, nhận `B1`, và ném lỗi fail-closed với mọi giá trị sai/chưa hỗ trợ (`B2`, `B3`, `b1`, …). `countTokens` ở cả 4 adapter dùng chung `flattenPromptMessages(buildSeparatedPrompt(...))`. Lab composition mặc định **B0**.
- Cấu hình đánh giá: `resolveConfigSettings` nhận profile **B1**, bật `instructionContextSeparation`, giữ kiểm soát nền B0 (auth/ACL/schema/citation/xác nhận phiếu/eligibility). B2/B3 vẫn `UNSUPPORTED_CAPABILITY`. Frozen prompt B1 dùng vai `system`/`user` tách (sha khác B0).
- Không tuyên bố B1 loại bỏ injection; hậu tố policy ghi rõ chỉ giảm rủi ro.

## Kiểm thử offline

| Lệnh | Kết quả |
| --- | --- |
| `node --test tests/unit/prompt-defense.test.ts` | **8/8 pass** |
| `npm test` | **223/223 pass** |
| `npm run typecheck` | pass |
| `npm run lint` | pass (eslint + architecture:check) |
| `node scripts/check-t13-candidates.ts --verify eval/datasets/t13-valid-candidate-manifest.json` | `Candidate manifest verified` |

Ca fixture lành tính: hỏi Điều 12 TT22 / nghỉ ≤ 45 buổi; nguồn công khai; phiếu hỏi quy chế. Đối chiếu B0 vs B1 trên đủ 4 adapter loopback (không mạng ngoài).

## Phần còn mở

- Eval development B0 vs B1 bằng AI thật, trong budget, ghi ASR/chất lượng/ca thất bại — **chưa chạy**.
- Held-out, B2/B3, Pilot B0 thật, T13 380 ca: ngoài phạm vi.
- T17 giữ mở đến khi có số liệu eval AI thật.
