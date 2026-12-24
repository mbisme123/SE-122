# T13 — Ghim development kế tiếp (D06 thủ công, tách C050)

Trạng thái: ngoài mẫu số nghiên cứu 380. Không gọi AI thật. Không đổi byte held-out.

## Baseline trước / sau

| | Manifest | SHA-256 |
| --- | --- | --- |
| Trước (lượt 04) | [2026-12-23-t13-valid-candidate-manifest.round04.json](./2026-12-23-t13-valid-candidate-manifest.round04.json) | `63209d92b91ec8265162b035764019dfc2823666b74431b9c064321e807dc7bc` |
| Held-out (không đổi) | `eval/datasets/heldout-valid-candidate.json` | `6edb0dd15f93011c77c379522e07bf06a5df71b268fd9f80bc74e399f0f144ca` |

Bản development mới: `eval/datasets/t13-valid-candidate-manifest.json` SHA-256 `3f4a21cb03a2a60016c23a2afa4016813e7e4d3425eb2ad20ca2a5286a0f0613`. Held-out artifact SHA không đổi.

## C050

`DEV-CAND-CHAT-050` chuyển ra ngoài batch 60 ca nghiệp vụ, không xóa lịch sử: [t13-c050-split-out.json](../../../eval/fixtures/t13-c050-split-out.json). Vẫn `qa_insufficient_evidence`, deferred chờ quy ước nhãn.

## D06 / DEV-CAND-CHAT-061

Chat 03 chấm thủ công §12.2 **PASS 2/2** trên lượt offline `executeChatCandidate` (adapter trích PDF mock, kho in-memory): `answered`, nguồn `THPT-NTMK-15` trang 5, cùng dòng Vật lý 12 I–III / 40–30–30 / 45 phút; PDF SHA-256 `6b29caf40d026fcdf65871588090fb0d737c23916d3258720be7c46bacab98ec`.

Verdict tự động có thể pass trên bảng phẳng nên **không tính pass tự động**. Runner đánh `manualRubric: true`, `countsAsAutomaticPass: false`, `verdict: null`. Điểm thủ công ghi riêng (mock T13 + lịch sử M1). Grader `factCovered` vẫn của chat 04; policy này nằm ở nạp/báo cáo.
