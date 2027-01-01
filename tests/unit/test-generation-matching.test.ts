import assert from "node:assert/strict";
import { test } from "node:test";
import {
  planSupplement,
  relatedRules,
  ruleGaps,
  similarRequirements,
} from "../../src/modules/test-generation/domain/matching.ts";

const need = (code: string, statement: string, quote = "") => ({
  code,
  module: "M",
  statement,
  quote,
});
const requirements = [
  need("YC-001", "Phiên đăng nhập hết hạn sau một thời gian không hoạt động."),
  need("YC-002", "Cán bộ nhập điểm giữa kỳ cho từng học sinh trong lớp."),
  need("YC-003", "Cán bộ hủy một cột điểm và phải ghi lý do."),
  need("YC-004", "Học sinh xem trước phiếu tư vấn trước khi gửi."),
  need("YC-005", "Hệ thống xuất danh sách lớp ra tệp."),
];
const rules = [
  {
    id: "R1",
    text: "Phiên đăng nhập hết hạn sau 8 giờ, hoặc sau 30 phút không hoạt động.",
  },
  { id: "R2", text: "Điểm từ 0 đến 10, tối đa 2 chữ số thập phân." },
  { id: "R3", text: "Hủy một cột điểm phải có lý do và giữ lịch sử." },
  { id: "R4", text: "Kho lạnh giữ mẫu máu ở âm tám mươi độ." },
];

const made = (ruleIds: string[], testData: string, note = "") => ({
  ruleIds,
  title: "",
  preconditions: "",
  steps: ["Mở chức năng"],
  testData,
  expected: "Hệ thống từ chối",
  note,
});

test("rule liên quan được chọn theo cụm từ chung, không đoán bừa", () => {
  const related = relatedRules(rules, requirements);
  assert.deepEqual(related.get("YC-001"), ["R1"]);
  assert.ok(related.get("YC-003")!.includes("R3"));
  assert.deepEqual(related.get("YC-005"), []);
});

test("rule chưa dùng và mốc số chưa ca nào thử đều được nêu", () => {
  const gaps = ruleGaps(rules, [
    made(["R1"], "Không thao tác 30 phút"),
    // A note that recites the rule does not count as trying its limits.
    made(["R2"], "Nhập 10,01", "Rule: điểm từ 0 đến 10, 2 chữ số"),
    made(["R3"], "Hủy cột điểm"),
  ]);
  assert.deepEqual(gaps, [
    { ruleId: "R1", used: true, missingNumbers: ["8"] },
    { ruleId: "R2", used: true, missingNumbers: ["0", "10", "2"] },
    { ruleId: "R4", used: false, missingNumbers: [] },
  ]);
});

test("giờ đồng hồ, kết quả mong đợi hay đơn vị khác không tính là đã thử", () => {
  const rule = [
    { id: "R1", text: "Phiên hết hạn sau 30 phút không hoạt động." },
  ];
  const missing = [{ ruleId: "R1", used: true, missingNumbers: ["30"] }];
  assert.deepEqual(
    ruleGaps(rule, [made(["R1"], "Đăng nhập lúc 08:30")]),
    missing,
  );
  assert.deepEqual(ruleGaps(rule, [made(["R1"], "30 dòng dữ liệu")]), missing);
  assert.deepEqual(
    ruleGaps(rule, [
      { ...made(["R1"], ""), expected: "Sau 30 phút bị đăng xuất" },
    ]),
    missing,
  );
  assert.deepEqual(ruleGaps(rule, [made(["R1"], "Số phút chờ: 30")]), []);
});

test("tên lớp và mã không tính là đã thử mốc số, đơn vị viết liền thì tính", () => {
  const score = [{ id: "R2", text: "Điểm từ 0 đến 10." }];
  assert.deepEqual(
    ruleGaps(score, [made(["R2"], "Lớp 10A1, lớp 10A, mã HS-0, điểm 5")]),
    [{ ruleId: "R2", used: true, missingNumbers: ["0", "10"] }],
  );
  assert.deepEqual(ruleGaps(score, [made(["R2"], "Điểm 0 và điểm 10")]), []);
  const size = [{ id: "R5", text: "Tệp tối đa 64 KiB." }];
  assert.deepEqual(ruleGaps(size, [made(["R5"], "Tệp CSV 64KiB")]), []);
});

test("số trong phép tính được tính là đã thử", () => {
  const gaps = ruleGaps(
    [{ id: "R9", text: "Tổng kết = (miệng + 3 × giữa kỳ) / 10." }],
    [made(["R9"], "8 và 9", "Phép tính: (8+3*9)/10 = 3,5")],
  );
  assert.deepEqual(gaps, []);
});

test("sinh bổ sung: mỗi rule đi kèm vài yêu cầu liên quan, gộp tối đa hai", () => {
  const plan = planSupplement([rules[0]!, rules[2]!, rules[3]!], requirements);
  assert.deepEqual(plan.skipped, ["R4"]);
  const items = plan.batches.flat();
  assert.ok(items.includes("rule:R1") && items.includes("rule:R3"));
  assert.ok(items.includes("YC-001") && items.includes("YC-003"));
  for (const batch of plan.batches) {
    assert.ok(batch.filter((i) => i.startsWith("rule:")).length <= 2);
    assert.ok(batch.filter((i) => !i.startsWith("rule:")).length <= 3);
  }
});

test("rule đã có ca dẫn thì hỏi lại đúng yêu cầu của ca đó", () => {
  const plan = planSupplement(
    [rules[3]!],
    requirements,
    new Map([["R4", ["YC-005"]]]),
  );
  assert.deepEqual(plan, { batches: [["YC-005", "rule:R4"]], skipped: [] });
});

test("vài chữ chung chưa đủ để coi là cùng chuyện", () => {
  const plan = planSupplement(
    [
      {
        id: "R5",
        text: "Tệp ZIP hồ sơ tối đa 25 MiB, giải nén 250 tệp; bản xem trước hết hạn sau 30 phút.",
      },
    ],
    [need("YC-001", "Bảng điểm CSV có bản xem trước để giáo viên xác nhận.")],
  );
  assert.deepEqual(plan, { batches: [], skipped: ["R5"] });
});

test("rule về tệp ZIP không bị gắn vào yêu cầu về tệp CSV", () => {
  const zip = {
    id: "R6",
    text: "Tệp ZIP tối đa 100 dòng; bản xem trước hết hạn sau 30 phút.",
  };
  const csv = need(
    "YC-001",
    "Tệp CSV tối đa 100 dòng; bản xem trước hết hạn sau 30 phút.",
  );
  assert.deepEqual(relatedRules([zip], [csv]).get("YC-001"), []);
  assert.deepEqual(planSupplement([zip], [csv]).skipped, ["R6"]);
});

test("hai dòng ma trận phân quyền khác chức năng không bị coi là trùng", () => {
  const row = (code: string, feature: string) =>
    need(
      code,
      `Chỉ học sinh được ${feature} của mình; giáo viên, cán bộ và cán bộ quản lý không có quyền này.`,
    );
  assert.deepEqual(
    [
      ...similarRequirements([
        row("YC-001", "kiểm tra điều kiện học vụ"),
        row("YC-002", "xem bảng điểm"),
      ]),
    ],
    [],
  );
});

test("yêu cầu gần trùng bị gắn cờ, khác con số thì không", () => {
  const similar = similarRequirements([
    need("YC-001", "Tệp CSV điểm chỉ được tối đa 100 dòng."),
    need("YC-002", "Tệp CSV điểm được phép tối đa 100 dòng."),
    need("YC-003", "Tệp CSV điểm được phép tối đa 64 KiB."),
    need("YC-004", "Cán bộ tải tệp CSV điểm lên để xem trước."),
  ]);
  assert.deepEqual([...similar], [["YC-002", "YC-001"]]);
});
