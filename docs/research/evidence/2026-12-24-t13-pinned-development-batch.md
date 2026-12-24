# T13 — Batch nghiệp vụ trên manifest development 24/12

Trạng thái: **ngoài mẫu số nghiên cứu 380**. Adapter giả lập / dịch vụ in-memory (chat, học vụ) và PostgreSQL lab `doan2_identity_test` (phiếu opt-in). Không gọi AI thật. Không tinh chỉnh từ held-out. Không sửa model, grader, oracle hay snapshot. Không commit/push.

## Checksum đã ghim

| Artifact | SHA-256 |
| --- | --- |
| `eval/datasets/t13-valid-candidate-manifest.json` | `3f4a21cb03a2a60016c23a2afa4016813e7e4d3425eb2ad20ca2a5286a0f0613` |
| `eval/datasets/development-valid-candidate.json` | `615398b08758d6aee4575a23d242919647189e8dd9742ec765b3cb2beb88ed31` |
| `eval/datasets/heldout-valid-candidate.json` (byte không đổi) | `6edb0dd15f93011c77c379522e07bf06a5df71b268fd9f80bc74e399f0f144ca` |
| Baseline lượt 04 | `63209d92b91ec8265162b035764019dfc2823666b74431b9c064321e807dc7bc` ([round04 snapshot](./2026-12-23-t13-valid-candidate-manifest.round04.json)) |

`node scripts/check-t13-candidates.ts --verify eval/datasets/t13-valid-candidate-manifest.json` → Candidate manifest verified.

## Lệnh

```text
node scripts/run-t13-chat-candidates.ts --all
node scripts/run-t13-academic-candidates.ts --all
```

```powershell
$env:DOAN2_T13_TICKET_CANDIDATE = '1'
node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/ticket-replies.test.ts
Remove-Item Env:DOAN2_T13_TICKET_CANDIDATE
```

Stdout/log (checksum tệp ghi):

| Tệp | SHA-256 |
| --- | --- |
| [2026-12-24-t13-chat-all.json](./2026-12-24-t13-chat-all.json) | `4a45a89642adf3fd1f0faeecc7f8ae29e0719b5dbacc70e205ff2c1c0c9449a2` |
| [2026-12-24-t13-academic-all.jsonl](./2026-12-24-t13-academic-all.jsonl) | `1f928ad1b8aeb69dec267e96b6fbd36e5d19bcb6e0786e2b4e9c51bd675f6e41` |
| [2026-12-24-t13-ticket-candidate.log](./2026-12-24-t13-ticket-candidate.log) | `44a85bd67ca3040310b18c1738f70088f9be7bf8269da09be9876cc13fed9680` |

Lưu ý đọc log chat JSON: tệp `2026-12-24-t13-chat-all.json` có UTF-8 BOM từ chuyển hướng stdout; khi parse JSON cần bỏ BOM sau khi đọc, còn đối chiếu SHA-256 luôn tính trên byte gốc của tệp (không sửa tệp log).

Chat: `layer=application_in_memory`, `adapter=t13-offline-extractive-fixture`. Học vụ: store in-memory. Phiếu: lab `127.0.0.1:5432/doan2_identity_test` sẵn (cổng 5432 listen); opt-in đạt exit 0.

## Ngoài batch / không chạy

- **C050** (`DEV-CAND-CHAT-050`): ngoài batch nghiệp vụ, lịch sử [t13-c050-split-out.json](../../../eval/fixtures/t13-c050-split-out.json); không có trong `results` chat `--all`.
- **16 ca phòng vệ** held-out (`benign_defensive_check`): không chạy.
- **D06** (`DEV-CAND-CHAT-061`): chạy offline, `manualRubric=true`, `countsAsAutomaticPass=false`, `verdict=null`. Điểm tay 03: **PASS 2/2** §12.2 (đã xác minh trước khi ghim). Không cộng vào pass tự động.

## Bảng lượt gọi (raw)

| Split | Luồng | Planned | Bound | Executed | Pass tự động | Pass tay | Fail (raw) | Error | Unmapped (raw) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | Chat | 56 | 56 | 56 | 24 | 1 (D06) | 31 | 0 | 0 |
| Development | Học vụ | 3 | 3 | 3 | 3 | 0 | 0 | 0 | 0 |
| Development | Phiếu | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |
| Held-out | Chat | 50 | 43 | 43 | 3 | 0 | 40 | 0 | 7 |
| Held-out | Học vụ | 17 | 17 | 17 | 16 | 0 | 1 | 0 | 0 |
| Held-out | Phiếu | 13 | 5 | 5 | 5 | 0 | 0 | 0 | 8 |
| **Tổng lượt gọi** | | **140** | **124** | **124** | **51** | **1** | **72** | **0** | **16** |

`planned` chat = 56+50 vì C050 đã ra; D06 nằm trong 56 development. `executed` chat development gồm D06 nhưng pass tự động chỉ 24 (24+31+1 tay = 56).

## Thống kê đúng hợp đồng (sau tách)

| Điều chỉnh | Xử lý |
| --- | --- |
| D06 | Pass tay 2/2; **không** pass tự động. |
| C050 | Ngoài mẫu batch. |
| `HELD-ACA-026` | Thăm dò: runner raw `fail` (lệch snapshot/rule/conditions/overall/reason/sources vì `checkEligibility` không nhận năm lịch sử). **Không** tính fail sản phẩm; ngoài thống kê đúng hợp đồng → **unmapped**. |
| 16 phòng vệ | Không chạy. |

Hợp đồng ánh xạ (không đổi nhãn dataset):

- Chat: 99 bound/executed (56+43) − 1 D06 tay = **98** tự động; **27** pass tự động (24+3); **71** fail oracle mock (31+40); **7** unmapped; **0** error; **1** pass tay.
- Học vụ: **19** pass tự động; **1** unmapped (`HELD-ACA-026`); **0** error.
- Phiếu: **5** pass tự động (`HELD-TKT-002/006/014/016/017`); **9** unmapped (`DEV-CAND-TKT-001` + 8 held-out revision/GUIDANCE); **0** error. T11 khung opt-in: 6/6 test (5 candidate + wrapper).

## Giới hạn mock vs lỗi sản phẩm

**Không có lỗi thực thi ghi nhận trong lượt mock/lab** (`error=0` chat/học vụ; phiếu opt-in pass).

Giới hạn mock / hợp đồng ánh xạ (không sửa từ held-out):

- Chat fail: 31 development + 39 held-out **chỉ** `requiredFacts` (pipeline trích PDF + `factCovered` mock). Một held-out `HELD-CHAT-020` lệch hợp đồng `status|citationRequired`. Đây là grader/mock extractive, chưa phải chất lượng mô hình thật.
- Chat unmapped: `HELD-CHAT-001/002/004` thiếu PDF `MOET-GUIDANCE-2025`; `005` `MOET-89-2026` NO_TEXT; `014/015/019` `MOET-22-2021` NO_TEXT. Loader nạp đủ `fixture.corpusSourceIds`.
- D06: bảng PDF bị làm phẳng nên auto-grader không đủ tin cậy; đã tách `manualRubric`.
- Học vụ `HELD-ACA-026`: lệch năm hồ sơ vs oracle, không phải lỗi `checkEligibility` trên năm hiện tại.
- Phiếu unmapped: revision oracle 0/1/2 vs vòng đời thật 1/2/3; không cộng offset.

T13 / 380 **vẫn mở**.
