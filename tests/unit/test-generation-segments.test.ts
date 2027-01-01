import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createDocumentReader } from "../../src/modules/test-generation/infrastructure/document-reader.ts";
import { readMarkdownLines } from "../../src/modules/test-generation/infrastructure/text-reader.ts";
import { speaksOf } from "../../src/modules/test-generation/domain/segments.ts";
import {
  estimateCalls,
  maskSecrets,
  matchScope,
  normalizeForMatch,
  packRequirements,
  packSegments,
  parseRulesFile,
  segmentSource,
  type SourceLine,
} from "../../src/modules/test-generation/public.ts";

const toLines = (text: string): SourceLine[] =>
  text.split("\n").map((raw, index) => {
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    return {
      text: heading ? heading[2]! : raw,
      headingLevel: heading ? heading[1]!.length : null,
      hidden: "",
      line: index + 1,
      page: null,
    };
  });
const squash = (text: string) => text.replace(/\s/g, "");
const srs = readFileSync("tests/fixtures/testgen/srs-thu-vien.md", "utf8");

test("không mất chữ: có tiêu đề, không tiêu đề, dòng rất dài", () => {
  for (const source of [
    srs,
    "Đoạn một\nvẫn đoạn một\n\nĐoạn hai",
    "x".repeat(10_000),
  ]) {
    const lines = toLines(source);
    const segments = segmentSource(lines);
    assert.equal(
      squash(segments.map((s) => s.text).join("")),
      squash(lines.map((l) => l.text).join("")),
    );
    assert.ok(segments.every((s) => s.text.length <= 4000));
    assert.deepEqual(
      segments.map((s) => s.ref),
      segments.map((_, i) => `S${String(i + 1).padStart(3, "0")}`),
    );
  }
});

test("tiêu đề thành đường dẫn, bước đánh số không cắt use case", () => {
  const segments = segmentSource(toLines(srs));
  const register = segments.find((s) => s.label.includes("UC-01"))!;
  assert.match(register.label, /2\. Chức năng > UC-01/);
  assert.match(register.text, /2\. Thủ thư nhập thông tin/);
  assert.match(register.text, /báo trùng/);
});

test("văn bản thường nhận 3.2. và UC-01, không nhận 1.", () => {
  const segments = segmentSource(
    toLines(
      "3.2. Quy tắc\nNội dung\n1. Người dùng nhập điểm.\nUC-01 Đăng nhập\nMô tả",
    ),
  );
  assert.deepEqual(
    segments.map((s) => s.label),
    ["3.2. Quy tắc", "UC-01 Đăng nhập"],
  );
});

const rules = (scope: string) => parseRulesFile(`## Module\n${scope}`);
const seg = (label: string, ref: string) => ({
  ref,
  label,
  text: label,
  hiddenText: "",
  startLine: 1,
  endLine: 1,
  page: null,
});

test("chọn sẵn đoạn theo phạm vi", () => {
  const segments = [
    seg("UC‑01 Đăng nhập", "S001"),
    seg("UC-10 Khác", "S002"),
    seg("3.2. Quy tắc chung", "S003"),
    seg("13.2 Mục khác", "S004"),
    seg("3.2.1 Của mục khác", "S005"),
  ];
  assert.deepEqual(
    matchScope(segments, rules("- A: UC-01, 3.2, UC-99"), "srs"),
    {
      selected: ["S001", "S003"],
      excluded: [],
      missingRefs: ["UC-99"],
      unmatched: [],
      unmatchedExclusions: [],
    },
  );
  assert.deepEqual(matchScope(segments, rules("- A: UC-1"), "srs").selected, [
    "S001",
    "S002",
    "S003",
    "S004",
    "S005",
  ]);
  assert.equal(
    matchScope(segments, rules("- Mượn sách"), "srs").selected.length,
    5,
  );
  assert.deepEqual(
    matchScope(segments, rules("- Đăng nhập\n- B: UC-10"), "srs").selected,
    ["S001", "S002"],
  );
});

test("so khớp bỏ qua khoảng trắng, dạng Unicode, gạch và nháy", () => {
  assert.equal(
    normalizeForMatch("  Điểm\u00a0“0–10”\n".normalize("NFD")),
    normalizeForMatch('Điểm "0-10"'),
  );
  assert.equal(normalizeForMatch("UC‑01"), "UC-01");
});

test("che giá trị bí mật, giữ tên biến và header", () => {
  const key = `sk-${"a1".repeat(20)}`;
  const masked = maskSecrets(
    [
      `key: ${key}`,
      "Authorization: Bearer abcdefghijklmnop1234",
      "postgres://app:mat-khau-that@localhost/db",
      "-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----",
    ].join("\n"),
  );
  assert.equal(masked.count, 4);
  for (const secret of [key, "abcdefghijklmnop", "mat-khau-that", "MIIabc"])
    assert.ok(!masked.text.includes(secret));
  assert.equal(masked.text.split("\n").length, 6);
  const names =
    "Header x-csrf-token, Idempotency-Key và biến OPENAI_API_KEY; Bearer token";
  assert.deepEqual(maskSecrets(names), { text: names, count: 0 });
});

test("gom lô không quá 4.000 ký tự, giữ thứ tự", () => {
  const segments = Array.from({ length: 7 }, (_, i) => ({
    ...seg("x", `S00${i + 1}`),
    text: "a".repeat(1500),
  }));
  const batches = packSegments(segments);
  assert.deepEqual(
    batches.flat(),
    segments.map((s) => s.ref),
  );
  assert.ok(batches.every((b) => b.length <= 2));
  assert.deepEqual(estimateCalls({ segments }), { extraction: 4 });
  const codes = ["a", "b", "c", "d"];
  // A large SRS must still fit in the 60 calls of one run.
  assert.equal(packRequirements(codes, 5)[0]!.length, 3);
  assert.equal(packRequirements(codes, 8)[0]!.length, 1);
  assert.equal(packRequirements(codes, 3)[0]!.length, 3);
});

test("dòng tiêu đề xấu rất dài vẫn đọc xong ngay", () => {
  const line = `# ${" ".repeat(50_000)}x\u2028y`;
  const start = performance.now();
  const [read] = readMarkdownLines(line);
  const ms = performance.now() - start;
  assert.ok(ms < 500, `${ms.toFixed(0)} ms`);
  assert.equal(read!.headingLevel, 1);
});

test("dòng bỏ module bỏ chọn tệp mã nguồn theo đường dẫn", () => {
  const segments = [
    seg("du-an/src/bao_cao/thong-ke.ts:1-5", "S001"),
    seg("du-an/src/muon/muon-sach.ts:1-17", "S002"),
    seg("du-an/app/BaoCaoThongKe.java:1-9", "S003"),
    seg("du-an/src/bao-cao.thong-ke/index.ts:1-2", "S004"),
  ];
  const left = (line: string) =>
    matchScope(segments, parseRulesFile(line), "code").excluded;
  assert.deepEqual(left("Không viết cho phần báo cáo thống kê"), [
    "S001",
    "S003",
    "S004",
  ]);
  assert.deepEqual(left("## Module không viết\n- Mượn sách"), ["S002"]);
});

test("module nêu rõ trong phạm vi không bị tên ngắn hơn loại mất", () => {
  const segments = [
    seg("3. Báo cáo thống kê lỗi nhập liệu", "S001"),
    seg("du-an/src/bao_cao/thong_ke_loi_nhap_lieu.ts:1-5", "S002"),
    seg("4. Báo cáo thống kê", "S003"),
  ];
  const scope = matchScope(
    segments,
    parseRulesFile(
      "## Module cần viết\n- Báo cáo thống kê lỗi nhập liệu\n## Module không viết\n- Báo cáo thống kê",
    ),
    "code",
  );
  assert.deepEqual(scope.excluded, ["S003"]);
  // A path folder or file must be the name, not merely begin with it.
  assert.deepEqual(
    matchScope(
      segments,
      parseRulesFile("Không viết cho phần báo cáo thống kê"),
      "code",
    ).excluded,
    ["S003"],
  );
});

test("cùng một tên vừa cần viết vừa bị loại thì xử lý như cũ", () => {
  const segments = [
    seg("2. Báo cáo", "S001"),
    seg("du-an/src/bao_cao/tong_hop.ts:1-5", "S002"),
    seg("du-an/src/muon/muon.ts:1-5", "S003"),
  ];
  assert.deepEqual(
    matchScope(
      segments,
      parseRulesFile(
        "## Module cần viết\n- Báo cáo\n## Module không viết\n- Báo cáo",
      ),
      "code",
    ).excluded,
    ["S001"],
  );
});

const markdown = (text: string) => segmentSource(readMarkdownLines(text));
const leftOut = (source: string, rulesText: string) =>
  matchScope(
    markdown(source),
    parseRulesFile(rulesText, () => true),
    "code",
  ).excluded;
const bothForms = (name: string) => [
  `## Module không viết\n- ${name}`,
  `Không viết cho ${name.toLowerCase()}`,
];

test("tên ngắn không kéo theo mục ngang hàng có tên dài hơn", () => {
  const source = [
    "# Báo cáo thống kê",
    "Xem số lượt mượn theo tháng.",
    "# Báo cáo thống kê lỗi nhập liệu",
    "Liệt kê dòng nhập sai.",
    "# Mượn sách",
    "Mỗi bạn đọc mượn tối đa 5 cuốn.",
  ].join("\n");
  for (const rulesText of bothForms("Báo cáo thống kê"))
    assert.deepEqual(leftOut(source, rulesText), ["S001"], rulesText);
});

test("tiêu đề đúng tên lấy cả cây con, bỏ qua số mục, mã và phần trong ngoặc", () => {
  for (const title of [
    "3.1. Báo cáo thống kê",
    "UC-07 Báo cáo thống kê (FR-05, FR-06)",
    "IV. UC‑07: Báo cáo thống kê.",
    "Module Báo cáo thống kê",
  ]) {
    const source = [
      `# ${title}`,
      "Xem số lượt mượn theo tháng.",
      "## Xuất tệp",
      "Tải bảng về máy.",
      "# Lịch báo cáo thống kê",
      "Hẹn giờ gửi thư.",
    ].join("\n");
    for (const rulesText of bothForms("Báo cáo thống kê"))
      assert.deepEqual(leftOut(source, rulesText), ["S001", "S002"], title);
  }
});

test("không tiêu đề nào đúng tên thì vẫn khớp tiêu đề chứa tên", () => {
  const source = [
    "# Lập và công bố thời khóa biểu",
    "Sinh lịch cho các lớp.",
    "# Xem thời khóa biểu cá nhân",
    "Học sinh xem lịch của mình.",
    "# Mượn sách",
    "Mỗi bạn đọc mượn tối đa 5 cuốn.",
  ].join("\n");
  for (const rulesText of bothForms("Thời khóa biểu"))
    assert.deepEqual(leftOut(source, rulesText), ["S001", "S002"], rulesText);
});

test("thư mục chung trùng đúng tên phần bị bỏ vẫn được tính", () => {
  const left = (paths: string[], line: string) =>
    matchScope(
      paths.map((path, i) => seg(`${path}:1-5`, `S00${i + 1}`)),
      parseRulesFile(line),
      "code",
    ).excluded;
  const line = "Không viết cho phần báo cáo thống kê";
  assert.deepEqual(
    left(["bao-cao-thong-ke/report.ts", "bao-cao-thong-ke/metrics.ts"], line),
    ["S001", "S002"],
  );
  assert.deepEqual(left(["bao-cao/thong-ke/report.ts"], line), ["S001"]);
  assert.deepEqual(
    left(["thu-vien-app/report.ts"], "Không viết cho phần thư viện"),
    [],
  );
});

test("SRS-DoAn2 với rules mẫu bỏ đúng các đoạn như trước", async () => {
  const rules = parseRulesFile(
    readFileSync("public/templates/testgen-rules-mau.md", "utf8"),
  );
  for (const [kind, expected] of [
    ["pdf", "17,26,27,28,29,30,31,32,33,41,42"],
    ["docx", "16,25,26,27,28,29,30,31,32,40,41"],
  ] as const) {
    const name = `SRS-DoAn2.${kind}`;
    const source = await createDocumentReader().read({
      name,
      bytes: new Uint8Array(readFileSync(`docs/reports/${name}`)),
    });
    assert.deepEqual(
      matchScope(segmentSource(source.lines), rules, "srs").excluded,
      expected.split(",").map((ref) => `S0${ref}`),
      kind,
    );
  }
});

const HEADING_STYLES = [
  "3 X",
  "3. X",
  "3) X",
  "3.1 X",
  "3.1. X",
  "3.1.2 X",
  "3.1.2. X",
  "3.1: X",
  "3.1 - X",
  "III. X",
  "Chương 3. X",
  "Chương 3: X",
  "Mục 3.1 X",
  "Phần II. X",
  "UC-26 X",
  "UC\u201126. X",
  "UC-26: X",
  "3.1 UC\u201126 X (FR\u201118)",
  "X (FR\u201102, FR\u201110)",
  "X:",
  "Module X",
  "Chức năng X",
  "3.1 Chức năng X",
  "**X**",
];

for (const style of HEADING_STYLES)
  test(`tiêu đề đúng tên kiểu "${style}" chỉ lấy nó và cây con`, () => {
    const source = [
      `# ${style.replace("X", "Báo cáo thống kê")}`,
      "Xem số lượt mượn theo tháng.",
      "## Xuất tệp",
      "Tải bảng về máy.",
      "# Báo cáo thống kê lỗi nhập liệu",
      "Liệt kê dòng nhập sai.",
    ].join("\n");
    for (const rulesText of bothForms("Báo cáo thống kê"))
      assert.deepEqual(leftOut(source, rulesText), ["S001", "S002"], rulesText);
  });

test("tên mở đầu bằng số hay giống số La Mã không bị cắt nhầm", () => {
  const doc = (...titles: string[]) =>
    titles.map((title) => `# ${title}\nNội dung của mục này.`).join("\n");
  for (const [name, titles] of [
    ["2FA", ["3.1 2FA", "2FA dự phòng", "FA"]],
    ["Xem điểm", ["Xem điểm", "Xem điểm cả lớp", "Em điểm"]],
    ["Điểm 15 phút", ["IV. Điểm 15 phút", "Điểm 15 phút bù", "Điểm phút"]],
    ["15 phút", ["15 phút", "30 phút", "15 phút bù"]],
  ] as const)
    assert.deepEqual(
      leftOut(doc(...titles), `## Module không viết\n- ${name}`),
      ["S001"],
      name,
    );
});

for (const [first, second] of [
  ["", ""],
  ["3.1. ", "3.2. "],
  ["3.1 ", "3.2 "],
])
  test(`ngoặc có chữ phân biệt hai mục, rules không ghi ngoặc thì lấy cả hai (số "${first}")`, () => {
    const source = [
      `# ${first}Báo cáo thống kê (Nội bộ) (FR\u201118)`,
      "Xem số lượt mượn theo tháng.",
      "## Xuất tệp",
      "Tải bảng về máy.",
      `# ${second}Báo cáo thống kê (Đối tác)`,
      "Gửi số liệu cho nhà sách.",
      "# Mượn sách",
      "Mỗi bạn đọc mượn tối đa 5 cuốn.",
    ].join("\n");
    const section = (name: string) => `## Module không viết\n- ${name}`;
    assert.deepEqual(leftOut(source, section("Báo cáo thống kê (Nội bộ)")), [
      "S001",
      "S002",
    ]);
    for (const rulesText of bothForms("Báo cáo thống kê"))
      assert.deepEqual(
        leftOut(source, rulesText),
        ["S001", "S002", "S003"],
        rulesText,
      );
  });

for (const [kept, left] of [
  ["Báo cáo (HK-2) theo lớp", "Báo cáo (HK-1) theo lớp"],
  ["Kiểm tra (ISO-14001) nội bộ", "Kiểm tra (ISO-9001) nội bộ"],
])
  test(`loại "${left}" không kéo theo "${kept}"`, () => {
    const source = [
      `# ${left}`,
      "Xem theo học kỳ.",
      `# ${kept}`,
      "Xem theo năm.",
    ].join("\n");
    const section = `## Module không viết\n- ${left}`;
    const wanted = `## Module cần viết\n- ${kept}\n`;
    for (const rulesText of [section, wanted + section])
      assert.deepEqual(leftOut(source, rulesText), ["S001"], rulesText);
    // A free-written line may go unapplied, but never takes the other one.
    const free = `Không viết cho ${left.toLowerCase()}`;
    assert.ok(!leftOut(source, free).includes("S002"), free);
  });

// What a reader would call "the heading holds the name": whole words, no more.
const holds = (label: string, name: string) => {
  const flat = (text: string) =>
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replaceAll("đ", "d")
      .replace(/\s+/gu, " ")
      .trim();
  const wanted = flat(name)
    .replace(/[.;:,]+$/, "")
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${wanted}(?![\\p{L}\\p{N}])`, "u").test(
    flat(label),
  );
};

test("đúng tên chỉ thu hẹp số đoạn chứa tên, không bao giờ thêm", () => {
  const base = "Báo cáo thống kê";
  const variants = [
    base,
    `${base} (FR-18)`,
    `${base} (HK-1)`,
    `${base} (HK\u20112)`,
    `${base} (Nội bộ)`,
    `${base} (HK-1) theo lớp`,
    `${base} (HK-2) theo lớp`,
    `${base} theo lớp`,
    `${base} lỗi nhập liệu`,
  ];
  const names = [
    ...variants,
    `${base}.`,
    `3.1 ${base}`,
    `UC-26 ${base}`,
    `Module ${base}`,
    `Chức năng ${base} (FR-18)`,
  ];
  for (const style of HEADING_STYLES) {
    const segments = markdown(
      variants
        .map((title) => `# ${style.replace("X", title)}\nNội dung của mục.`)
        .join("\n"),
    );
    assert.equal(segments.length, variants.length, style);
    for (const name of names) {
      const rules = parseRulesFile(
        `## Module không viết\n- ${name}`,
        () => true,
      );
      const more = matchScope(segments, rules, "srs")
        .excluded.map((ref) => segments.find((s) => s.ref === ref)!.label)
        .filter((label) => !holds(label, name));
      assert.deepEqual(more, [], `${style} / ${name}`);
    }
  }
});

test("dòng viết tự do: ngoặc chứa mã là một phần của tên, ngoặc ghi chú thì không", () => {
  const doc = (...titles: string[]) =>
    titles.map((title) => `# ${title}\nNội dung của mục này.`).join("\n");
  const excludes = (line: string) =>
    parseRulesFile(line, () => true).excludedModules;
  assert.deepEqual(
    leftOut(
      doc("Báo cáo (HK-1)", "Báo cáo (HK-2)"),
      "Không viết cho phần Báo cáo (HK-1)",
    ),
    ["S001"],
  );
  for (const [line, names] of [
    ["Không viết cho phần Thanh toán (chưa làm)", ["Thanh toán"]],
    ["Không viết cho phần Thanh toán (chưa làm) nhé.", ["Thanh toán"]],
    ["Không viết cho phần Thanh toán (chưa làm vì bận)", ["Thanh toán"]],
    ["Không viết cho phần Thanh toán vì chưa làm", ["Thanh toán"]],
    ["Không viết cho phần Thanh toán (chưa xong) và phần Kho", ["Thanh toán"]],
    [
      "Không viết cho phần Báo cáo thống kê lớp học (HK-1)",
      ["Báo cáo thống kê lớp học (HK-1)"],
    ],
    ["Không viết cho phần Báo cáo (FR-02, FR-10)", ["Báo cáo (FR-02, FR-10)"]],
    ["Không viết cho phần Thanh toán (trừ hoàn tiền) nữa", []],
    ["Không viết cho phần Báo cáo (HK-1) cuối kỳ", ["Báo cáo (HK-1) cuối kỳ"]],
    [
      "Không viết cho phần Báo cáo (Nội bộ) cuối kỳ",
      ["Báo cáo (Nội bộ) cuối kỳ"],
    ],
  ] as const)
    assert.deepEqual(excludes(line), names, line);
});

test("chữ Vì viết hoa là một phần của tên, không mở đầu lý do", () => {
  const excludes = (line: string) =>
    parseRulesFile(line, () => true).excludedModules;
  for (const [line, names] of [
    [
      "Không viết cho phần Quản lý quỹ Vì người nghèo",
      ["Quản lý quỹ Vì người nghèo"],
    ],
    ["Không viết cho phần Quản lý quỹ vì người nghèo", ["Quản lý quỹ"]],
    ["Không viết cho phần Quản lý quỹ, Vì chỉ luồng thử nghiệm còn thiếu.", []],
    ["Không viết cho phần Quản lý quỹ, vì chỉ luồng thử nghiệm còn thiếu.", []],
    ["Không viết cho phần Thanh toán (chưa làm) Nhé", ["Thanh toán"]],
  ] as const)
    assert.deepEqual(excludes(line), names, line);
});

test("tiêu đề SRS trông như đường dẫn không bị khớp như tệp mã", () => {
  const segments = markdown(
    "# services/bao-cao-thong-ke.ts:12-18\nMô tả.\n# Mượn sách\nMô tả.",
  );
  const rules = parseRulesFile("## Module không viết\n- Báo cáo thống kê");
  assert.deepEqual(matchScope(segments, rules, "srs").excluded, []);
  assert.deepEqual(matchScope(segments, rules, "code").excluded, ["S001"]);
  assert.equal(speaksOf(segments, [], "srs")("Báo cáo thống kê"), false);
  assert.equal(speaksOf(segments, [], "code")("Báo cáo thống kê"), true);
});
