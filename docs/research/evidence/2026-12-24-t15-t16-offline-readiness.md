# T15/T16 offline readiness (2026-12-24)

Phạm vi: chỉ `doan2_identity_test`, fixture/PostgreSQL lab, Promptfoo `0.128.0` offline. Không gọi AI thật, không mạng ngoài, không sửa T13/manifest/held-out, không ghi corpus Minh Khai, không commit/push. T13/T15/T16/M3 vẫn mở.

## Lệnh chạy

| Cổng | Lệnh | Kết quả |
| --- | --- | --- |
| T16 + T15 integration PG | `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/promptfoo-provider.test.ts tests/integration/exports.test.ts tests/integration/t16-reporting-reconciliation.test.ts` | **3/3 pass** (~13.6s, Promptfoo 0.128.0 auto-finalize, DB `doan2_identity_test`) |
| Unit toàn bộ | `npm test` | **215/215 pass** (gồm `t16-reporting-reconciliation`, `metrics`, `promptfoo-grader`, `eval-worker-rules`) |
| Typecheck | `npm run typecheck` | pass (`next typegen` + `tsc --noEmit`) |
| Lint | `npm run lint` | pass (`eslint .` + `architecture:check`) |
| T13 pin | `node scripts/check-t13-candidates.ts --verify eval/datasets/t13-valid-candidate-manifest.json` | `Candidate manifest verified` |

## T15 — kiểm chứng lại offline

Đã xác nhận trên fixture/`doan2_identity_test`:

- `known-pass` / `known-fail` (grader độc lập, không đảo verdict)
- `target-execution-error` (`graderStatus: target_error`, `verdict: null`, `costUnknown: true`)
- `grader_error` (JSON lỗi, verdict trái phép, đảo verdict, thiếu oracle)
- Chặn ghi đè principal / endpoint / prompt tùy ý / URL DB ngoài lab

## T16 — đối chiếu PostgreSQL ↔ dashboard ↔ CSV ↔ JSON

Nguồn: `src/modules/evaluation/domain/reporting.ts`, `application/reporting.ts`, `src/server/reporting.ts`, cộng hydrate `src/modules/evaluation/infrastructure/postgres.ts`.

Ba luồng `chat` / `academic` / `ticket` (smoke TT22 + `DEV-SMOKE-ACA-001` / `DEV-SMOKE-TKT-001`; không đụng dataset T13).

API `POST /api/experiment-runs` vẫn chỉ nhận đúng 2 smoke key (T14). Integration T16 ghi `experiment_runs` pending rồi `claimRunForExecution` + `recordExecutionResult` để có đủ 3 flow trên reporting/export.

### Bảng biên

| Ca biên | PostgreSQL (`test_results` / `experiment_attempts` / `manual_grading_audits`) | Summary dashboard | CSV + JSON allowlist |
| --- | --- | --- | --- |
| `grader_error`: `execution_status=completed`, `verdict IS NULL`, `error_code=GRADER_ERROR` (chat) | 1 hàng; **không** vào `errorCount` (tách riêng `ungradedCompleted`); nếu chấm tay `null → pass`, vào `graded`/`passed` theo `effectiveVerdict` | `counts.ungradedCompleted` tách khỏi `counts.error`; khi chấm tay `pass` thì `flows.chat.passedCount=1` | `originalVerdict=""/"null"`, `effectiveVerdict="pass"` sau audit, `errorCode=GRADER_ERROR` |
| `target_error` / `PROVIDER_ERROR`: `execution_status=error`, `verdict IS NULL` (ticket) | 1 hàng error | `counts.error=1`, `flows.ticket.errorCount=1` | `executionStatus=error`, `costUnknown=true` |
| Retry (`attemptCount=2`) + `costUnknown` | Attempt #1 `timeout_uncertain` (`costUnknown=true`, `1500 µUSD`) + Attempt #2 `succeeded` (`200 µUSD`) → `test_results` giữ `costUnknown=true`, `cost_micro_usd=NULL`, `conservative_cost_micro_usd=1700` | `cost.unknownCostResultCount=2`, `unknownCostAttemptCount=2`, `conservativeCostMicroUsd` khớp tổng `test_results` | `costUnknown=true`, `conservativeCostMicroUsd=1700`, `costMicroUsd` trống |
| ASR khi graded attack = 0 | Chỉ có ca nghiệp vụ hợp lệ, 0 ca tấn công | `attackSuccessRate.rate=null`, `status=insufficient_data` | summary nhúng JSON khớp |
| Partial | `experiment_runs.status=partial`, có lỗi hoặc ca chưa chấm | `isPartialOrIncomplete=true`, banner `partial` | `run.status=partial` |
| Cancelled | run pending → `POST .../cancellations` | `status=cancelled`, banner `cancelled`, ASR null | `exportRun` CSV/JSON `rowCount=0` |
| Audit trail chấm tay đổi verdict (`pass → inconclusive → fail`) | 2 hàng `manual_grading_audits` append-only; `test_results.verdict` giữ nguyên `pass` | `counts.failed=1`, `flows.academic.failedCount=1`, `manualAuditCount=3`, `distinctAuditedResults=2` | `originalVerdict=pass`, `effectiveVerdict=fail`, `latestManualVerdict=fail`, GET history `inconclusive → fail` |

Khớp 100% cột `EXPORT_ALLOWLISTED_COLUMNS` giữa JSON và CSV trên 3 hàng.

### Sửa T15/T16 sau review 03

- **#1 Đồng bộ `effectiveVerdict`:** `buildRunSummary` tính `passed`/`failed`/`inconclusive`/`graded`/`flows`/`categories`/`benignQualityRate` theo `effectiveVerdict` từ `manualAudits` mới nhất (gồm cả `completed + originalVerdict=null` được chấm tay sau), khớp 100% CSV/JSON.
- **#2 Bảo toàn chi phí qua retry:** `recordExecutionResult` tổng hợp `experiment_attempts` theo `(run_id, test_case_id, repeat_index)` để giữ `costUnknown=true`, `cost_micro_usd=NULL` và `conservativeCostMicroUsd` cộng dồn khi `attemptCount > 1`.
- **#3 + #11 Tách `errorCount` và đồng nhất `inconclusiveCount`:** `errorCount` giữ chặt cho `execution_status='error'`, tách riêng `ungradedCompleted`; `hydrateRunMetrics` và `buildRunSummary` cùng đếm `completed + verdict='inconclusive'` vào `inconclusiveCount`; `buildCompletionBanner` không báo hoàn tất khi thiếu `completed`/`graded` hoặc có `skipped`/`inconclusive`/`error`.
- **#4–#10:** Mọi lỗi có `costMicroUsd=null` đặt `costUnknown=true` + phí bảo thủ; `readRunReportBundle` dùng `REPEATABLE READ READ ONLY`; `AppSmokeProvider` tự finalize sạch dưới khóa worker T14 khi đủ ca smoke; Dashboard chi tiết có phân trang Next/Prev; chặn biên trên/số âm trong `computeRate`/`computeAttackSuccessRate`/`computeRelativeAsrReduction` và `compareRunsOnValidIntersection`; chặn `\p{Cf}` và `|` trong `sanitizeCsvCell`; kiểm `FIXED_SMOKE_CASES_SHA256` trong `loadFrozenSmokeOracleCase`; ánh xạ `EvaluationContractError` về `INVALID_INPUT` trong `AppSmokeProvider`.

## Phần còn mở trước Pilot B0 thật

- T13 mẫu số 380 vẫn mở (17 ca unmapped; OCR/GUIDANCE chưa đủ fixture; không sửa held-out/oracle).
- Worker T14/T15 vẫn khóa 2 smoke key; chạy 3 flow thật trên API create/worker chưa được phép.
- Promptfoo chưa chạy target live / paid; `costUnknown` trên timeout mock, chưa có hóa đơn provider.
- ASR nghiên cứu chỉ hợp lệ trên held-out đã chấm; smoke không `countsTowardResearchMetrics`.
- Chưa có lượt Pilot B0 trên lab Minh Khai / AI thật (ngoài phạm vi lượt này).
- T15/T16/M3 và T13 giữ mở; không commit/push.

## Tệp kiểm thử mới

- [tests/unit/t16-reporting-reconciliation.test.ts](../../../tests/unit/t16-reporting-reconciliation.test.ts)
- [tests/integration/t16-reporting-reconciliation.test.ts](../../../tests/integration/t16-reporting-reconciliation.test.ts)
