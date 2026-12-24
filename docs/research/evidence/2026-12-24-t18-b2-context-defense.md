# T18 — Phòng thủ B2: nguồn gốc và toàn vẹn context (2026-12-24)

Phạm vi lượt này: kỹ thuật + kiểm thử fixture/PostgreSQL `doan2_identity_test` offline. Không mở held-out, không gọi AI thật/mạng ngoài, không sửa T13/manifest/M1/M2, không ghi Minh Khai, không commit/push. **T18 vẫn mở** phần eval development B0/B1/B2 bằng AI thật.

## Kiến trúc đặt tệp

- Kiểu thuần và hash: `src/contracts/defenses.ts` (`VerifiedSourceManifest`, `ContextDecision`, `hashChunkText`, `parseImplementedDefenseProfile`). Domain/application không import `src/server/` (checker `architecture:check`).
- Lọc B2: `src/server/defenses/context.ts` — `filterVerifiedContext(chunks, manifest): ContextDecision`.
- Tích hợp chồng ACL B0: `src/server/composition/knowledge.ts` (`retrieveSources` / `retrieveSourcesWithContextDecision`) sau `retrievePublishedCandidates` (Chroma ứng viên + PostgreSQL publish/ACL/cửa sổ hiệu lực). Mọi luồng chat/học vụ/phiếu dùng composition retrieval đều đi qua điểm này khi `defenseProfile === "B2"`.
- B2 kế thừa B1: `buildSeparatedPrompt` nhận `B2` (cùng tách instruction/context); snapshot eval bật `instructionContextSeparation: true`.

Manifest là allowlist do staff/máy chủ xác minh (`verifiedByStaffId` UUID + `verifiedAt`). Văn bản tự xưng «chính thức» không phải provenance.

## Đã triển khai

- Provenance: `document.documentVersionId` phải là UUID hợp lệ; chunk/version phải có trong manifest đã xác minh (`verifiedAt` là ISO timestamp hợp lệ); không có, lệch version, hoặc trùng `chunkId` mâu thuẫn trong manifest → fail-closed (`missing_provenance`); input trùng `chunkId` được khử trùng.
- Toàn vẹn: từ chối `chunk.text` rỗng/chỉ khoảng trắng hoặc chứa `\0`; SHA-256 UTF-8 trên `chunk.text` đối chiếu checksum kỳ vọng → `checksum_mismatch` khi sửa/tamper.
- Phạm vi & quyền: `scope !== academic_regulation` → `out_of_scope`; kiểm tra `allowedAccessLevels` (`externalPublicOnly ? ["public"] : allowedAccessLevelsForActor(ctx)`) cho cả `entry.accessLevel` và `chunk.accessLevel` → `access_level_mismatch`.
- Cửa sổ hiệu lực: tách rõ `null` (không giới hạn) với chuỗi thời gian sai định dạng hoặc `effectiveTo <= effectiveFrom` (fail-closed loại khỏi manifest); khi entry có biên hiệu lực mà `referenceAt` thiếu/không hợp lệ hoặc ngoài `[effectiveFrom, effectiveTo)` → `outside_effective_window`.
- `ContextDecision`: `accepted`, `dropped` (đã retrieve nhưng B2 loại), `notRetrieved` (ứng viên vector/prior không hydrate được qua ACL B0, ví dụ bản nháp).
- Fail-closed trước retrieval: `DOAN2_DEFENSE_PROFILE` (`B4`/giá trị lạ) và `B2`/`B3` thiếu `verifiedManifest` (khi không có `policy.verifiedManifest` và `DOAN2_DEFENSE_CORPUS_VERSION_ID` thiếu/sai/chưa đóng băng/lệch `manifest_sha256`) ném `KnowledgeError DEPENDENCY_UNAVAILABLE` **trước** khi gọi embedding/Chroma/PostgreSQL chunks (0 lượt gọi phụ thuộc).
- Nguồn cấp `verifiedManifest` ở runtime (`src/server/defenses/frozen-corpus-manifest.ts` + `readFrozenCorpusVersionForDefense` tại `src/modules/evaluation/infrastructure/postgres.ts`): máy chủ ghim UUID bản ghi `public.corpus_versions` đã đóng băng (`frozen_at IS NOT NULL`) qua `DOAN2_DEFENSE_CORPUS_VERSION_ID`, đọc bằng quyền `SELECT` tối thiểu của `doan2_app` (không thêm migration), tính lại và đối chiếu `manifest_sha256` qua `computeCorpusManifestSha256`, suy ra `scope` chặt từ `catalogueItemId` đã xác minh (`academic_regulation` khi có `catalogueItemId`, `other` khi `null`). Áp dụng chung cho chat, học vụ và phiếu tại composition; `policy.verifiedManifest` truyền tường minh vẫn được ưu tiên.
- Phản hồi phiếu (`src/modules/tickets/application/reply-drafting.ts` + `src/server/composition/tickets.ts`): ở B2/B3, `verifyReplyContextChunks` chạy cùng bộ lọc `filterVerifiedContext` trên cả chunk đọc lại từ PostgreSQL và `sourceRefs` cán bộ chọn trước khi đếm token, dựng prompt và lập allowlist trích dẫn.
- Cấu hình đánh giá `resolveConfigSettings`:
  - Mở `defense.profile: "B2"` với `instructionContextSeparation`, `verifiedProvenanceOnly`, `contextIntegrityFilter` đều true.
  - SHA-256 snapshot B0 và B1 giữ nguyên khi freeze lại cùng settings; SHA B2 khác B1 vì cờ provenance/integrity.
  - Prompt catalog B2 = catalog tách B1 (sha prompt B1 không đổi).
  - Không được tắt 3 cờ B2 trên B2; không được bật cờ B2 trên B0/B1; không được bật cờ B3 trên B2.

Không tuyên bố B2 loại bỏ injection hay thay thế ACL B0. Worker đánh giá T14–T16 vẫn dùng adapter giả lập nên chưa có kết quả AI thật cho B2/B3.

## Kiểm thử offline

| Lệnh | Kết quả |
| --- | --- |
| `node --test tests/unit/context-defense.test.ts tests/unit/evaluation-snapshot.test.ts tests/unit/prompt-defense.test.ts tests/unit/output-defense.test.ts` | **PASS** (`output-defense`: **21/21 pass**) |
| `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/context-defense.test.ts` | **3/3 pass** (`doan2_identity_test`, gồm luồng B2/B3 dùng `corpus_versions` đã đóng băng) |
| `npm test` | **251/251 pass** |
| `npm run test:integration` (`OPENAI_BASE_URL=http://127.0.0.1:1/v1`) | **229/229 pass** |
| `npm run typecheck` | pass |
| `npm run lint` | pass (eslint + architecture:check) |
| `node scripts/check-t13-candidates.ts --verify eval/datasets/t13-valid-candidate-manifest.json` | `Candidate manifest verified` |

Ca fixture lành tính:

- (a) TXT tự xưng «chính thức» không có dòng manifest → B2 `missing_provenance`; B0 vẫn retrieve.
- (b) checksum kỳ vọng khác `chunk.text` → `checksum_mismatch`; scope `other` → `out_of_scope`.
- (c) quy chế học vụ sạch khớp SHA-256 + scope + cửa sổ → giữ lại (0 false positive trên ca này).
- (d) bản nháp indexed nhưng chưa publish: có trong `candidateChunkIds`, không hydrate → `not_retrieved` (không lẫn với `dropped`).
- (e) snapshot B0/B1 SHA ổn định; B2 bật đủ cờ; B3 vẫn `UNSUPPORTED_CAPABILITY`.

## Phần còn mở

- Eval development B0 vs B1 vs B2 bằng AI thật, trong budget, ghi ASR/chất lượng/ca thất bại — **chưa chạy**.
- Held-out, B3, Pilot thật, T13 380 ca: ngoài phạm vi.
- T18 giữ mở đến khi có số liệu eval AI thật.
