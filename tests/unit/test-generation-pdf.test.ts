import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createDocumentReader } from "../../src/modules/test-generation/infrastructure/document-reader.ts";
import {
  layoutPdf,
  type PdfLine,
  type PdfPage,
} from "../../src/modules/test-generation/infrastructure/pdf-layout.ts";
import { readPdfPages } from "../../src/modules/test-generation/infrastructure/pdf-reader.ts";
import { readDocx } from "../../src/modules/test-generation/infrastructure/docx-reader.ts";
import {
  matchScope,
  parseRulesFile,
  segmentSource,
  type SourceLine,
} from "../../src/modules/test-generation/public.ts";
import { assertGrows } from "../fixtures/testgen/growth.ts";
import { makePdf } from "../fixtures/testgen/pdf.ts";

const bytes = (path: string) => new Uint8Array(readFileSync(path));
const read = (path: string) =>
  createDocumentReader().read({ name: "a.pdf", bytes: bytes(path) });
const rules = parseRulesFile(
  readFileSync("public/templates/testgen-rules-mau.md", "utf8"),
);
const plainDash = (text: string) => text.replace(/[\u2010-\u2015]/g, "-");

/** The headings of the parts the sample rules pick, without their parents. */
function picked(lines: readonly SourceLine[]) {
  const segments = segmentSource(lines);
  const scope = matchScope(segments, rules, "srs");
  return {
    missing: scope.missingRefs,
    segments,
    chosen: segments.filter((s) => scope.selected.includes(s.ref)),
  };
}
const leaves = (labels: readonly { label: string }[]) => [
  ...new Set(labels.map((s) => plainDash(s.label.split(" > ").at(-1)!))),
];

test("SRS bản PDF: chọn đúng những phần như bản Word", async () => {
  const pdf = await read("docs/reports/SRS-DoAn2.pdf");
  assert.equal(pdf.kind, "srs");
  const { lines } = pdf;
  assert.deepEqual(
    [...new Set(lines.map((l) => l.headingLevel).filter(Boolean))].sort(),
    [1, 2, 3],
  );
  // Neither the table of contents nor the running header is text to read.
  assert.ok(!lines.some((l) => /\.{6,}/.test(l.text)));
  assert.ok(!lines.some((l) => l.text.startsWith("SRS – Trợ lý")));
  assert.ok(lines.every((l) => l.page !== null && l.line === null));
  // Each line of the table of contents that was dropped is listed.
  const contents = pdf.skipped.filter((s) => s.reason === "dòng mục lục");
  assert.ok(contents.length >= 40, String(contents.length));
  assert.ok(contents.every((s) => /^trang \d+: \S/.test(s.path)));
  assert.equal(pdf.skipped.length, contents.length);

  const found = picked(lines);
  assert.deepEqual(found.missing, []);
  assert.deepEqual(
    leaves(found.chosen),
    leaves(picked(readDocx(bytes("docs/reports/SRS-DoAn2.docx"))).chosen),
  );
  assert.equal(leaves(found.chosen).length, 9);
  assert.ok(found.segments.every((s) => s.text.length <= 4000 && s.page! > 0));
  // Every word of each chosen part is there, and no other word.
  const word = picked(readDocx(bytes("docs/reports/SRS-DoAn2.docx"))).chosen;
  const words = (texts: string[]) =>
    texts
      .join(" ")
      .normalize("NFC")
      .replace(/[\u2010-\u2015]/g, "-")
      .match(/[\p{L}\p{N}]+/gu)!
      .sort();
  for (const part of word) {
    const label = leaves([part])[0];
    assert.deepEqual(
      words(
        found.chosen.filter((s) => leaves([s])[0] === label).map((s) => s.text),
      ),
      words(word.filter((s) => leaves([s])[0] === label).map((s) => s.text)),
      label,
    );
  }
});

test("rules bản PDF đọc ra giống rules bản Markdown", async () => {
  const { text, skipped } = await createDocumentReader().readText({
    name: "rules.pdf",
    bytes: bytes("tests/fixtures/testgen/rules-mau.pdf"),
  });
  assert.deepEqual(skipped, []);
  const parsed = parseRulesFile(text);
  const shape = (value: typeof rules) => ({
    items: value.items.map((item) => [item.kind, item.text]),
    modules: value.modules,
    excluded: value.excludedModules,
    techniques: value.techniques,
    codePattern: value.codePattern,
    groupBy: value.groupBy,
    max: value.maxCasesPerRequirement,
  });
  assert.deepEqual(shape(parsed), shape(rules));
});

test("PDF quét, có mật khẩu, quá 200 trang hoặc hỏng thì báo rõ", async () => {
  const documents = "tests/fixtures/documents";
  for (const [name, message] of [
    ["no-text.pdf", /không có chữ.*bản quét/],
    ["empty_protected.pdf", /mật khẩu/],
    ["two-hundred-one-pages.pdf", /200 trang/],
  ] as const)
    await assert.rejects(read(`${documents}/${name}`), {
      code: "UNSUPPORTED_FILE",
      message,
    });
  await assert.rejects(
    createDocumentReader().read({
      name: "a.pdf",
      bytes: new TextEncoder().encode("%PDF-1.4\nrác"),
    }),
    { code: "UNSUPPORTED_FILE" },
  );
  await assert.rejects(
    createDocumentReader().read({
      name: "a.pdf",
      bytes: new TextEncoder().encode("không phải PDF"),
    }),
    { code: "UNSUPPORTED_FILE" },
  );
  const many = await read(`${documents}/two-hundred-pages.pdf`);
  assert.equal(many.lines.at(-1)!.page, 200);
});

test("trang không có chữ được kể ra, trang khác vẫn đọc", async () => {
  const mixed = await read("tests/fixtures/documents/mixed-blank-text.pdf");
  assert.deepEqual(
    mixed.lines.map((l) => [l.text, l.page]),
    [["Only text page", 2]],
  );
  assert.deepEqual(mixed.skipped, [
    { path: "trang 1", reason: "không có chữ, có thể là ảnh" },
  ]);
});

const line = (text: string, over: Partial<PdfLine> = {}): PdfLine => ({
  text,
  x: 72,
  y: 400,
  size: 13,
  bold: false,
  ...over,
});
const page = (lines: PdfLine[]): PdfPage => ({ height: 800, lines });

test("tiêu đề chỉ bằng chữ đậm ở bìa thì vẫn dùng mã mục trong thân bài", () => {
  const { lines } = layoutPdf([
    page([
      line("ĐẶC TẢ HỆ THỐNG", { bold: true, size: 18, y: 700 }),
      line("ĐỒ ÁN MÔN HỌC", { bold: true, size: 14, y: 500 }),
      line("UC-01 Đăng nhập", { y: 300 }),
      line("Người dùng nhập mật khẩu.", { y: 280 }),
    ]),
  ]);
  assert.ok(lines.every((l) => l.headingLevel === null));
});

test("đọc PDF tăng theo độ dài, kể cả dòng viết bất thường", async () => {
  // One very long line, in the shapes that trip a pattern.
  for (const unit of [".", "1", " .", "1. ", "UC-", "• ", "a.1 "])
    await assertGrows(
      unit,
      (length) => [
        page([line(unit.repeat(Math.ceil(length / unit.length)) + "x")]),
      ],
      layoutPdf,
    );
  // Many short lines: headings, repeated headers and wrapped titles.
  await assertGrows(
    "dòng",
    (length) =>
      Array.from({ length: Math.ceil(length / 2_000) }, () =>
        page(
          Array.from({ length: 100 }, (_, index) =>
            line(`Mục ${index} của trang`, {
              y: 780 - index * 7,
              bold: index % 2 === 0,
              size: 15,
            }),
          ),
        ),
      ),
    layoutPdf,
  );
  // One heading that wraps over every line of a page.
  await assertGrows(
    "tiêu đề dài",
    (length) => [
      page(
        Array.from({ length: Math.ceil(length / 10) }, (_, index) =>
          line("chữ đậm", { bold: true, size: 15, y: 1e6 - index * 16 }),
        ),
      ),
    ],
    layoutPdf,
  );
  // The whole reader, on real files.
  const reader = createDocumentReader();
  await assertGrows(
    "tệp PDF",
    (length) =>
      makePdf(
        Array.from({ length: Math.ceil(length / 4_000) }, (_, page) =>
          Array.from(
            { length: 50 },
            (_, row) => `page ${page} line ${row} ${"word ".repeat(12)}`,
          ),
        ),
      ),
    (file) => reader.read({ name: "a.pdf", bytes: new Uint8Array(file) }),
    200_000,
  );
});

const leader = (title: string, number: number) => `${title} ........ ${number}`;
const stacked = (texts: readonly string[], bold: readonly string[] = []) =>
  page(
    texts.map((text, index) =>
      line(text, { y: 700 - index * 30, bold: bold.includes(text) }),
    ),
  );

test("dòng có dấu chấm dẫn mà không chắc là mục lục thì giữ", () => {
  for (const rows of [
    // Fees: nothing later in the document has these titles.
    [
      leader("Học phí lớp 10", 500000),
      leader("Phí gửi xe", 1),
      leader("Phí ăn trưa", 2),
      leader("Phí đồng phục", 3),
    ],
    // One line that repeats a later title is not a table of contents.
    [leader("1. Giới thiệu", 1), "1. Giới thiệu", "Nội dung."],
    // The numbers run backwards.
    [leader("A", 3), leader("B", 2), leader("C", 1), "A", "B", "C"],
  ]) {
    const { lines, dropped } = layoutPdf([
      stacked(rows),
      stacked(["x"]),
      stacked(["y"]),
    ]);
    assert.deepEqual(dropped, []);
    assert.deepEqual(lines.map((l) => l.text).filter(Boolean), [
      ...rows,
      "x",
      "y",
    ]);
  }
});

test("chỉ dòng mục lục chắc chắn mới bị bỏ, và được kể ra", () => {
  const headings = ["1. Giới thiệu", "1.1. Mục tiêu", "2. Phạm vi"];
  const { lines, dropped } = layoutPdf([
    stacked([
      "Mục lục",
      leader("1. Giới thiệu", 2),
      leader("1.1. Mục tiêu", 2),
      leader("2. Phạm vi", 3),
      leader("Mục không có trong bài", 3),
    ]),
    stacked(
      ["1. Giới thiệu", "1.1. Mục tiêu", leader("Phí trọn gói", 1)],
      headings,
    ),
    stacked(["2. Phạm vi", "Nội dung."], headings),
  ]);
  assert.deepEqual(dropped, [
    { page: 1, text: "1. Giới thiệu" },
    { page: 1, text: "1.1. Mục tiêu" },
    { page: 1, text: "2. Phạm vi" },
  ]);
  const kept = lines.map((l) => l.text);
  assert.ok(kept.includes(leader("Mục không có trong bài", 3)));
  assert.ok(kept.includes(leader("Phí trọn gói", 1)));
});

const readBuilt = (pages: Parameters<typeof makePdf>[0]) =>
  createDocumentReader().read({ name: "a.pdf", bytes: makePdf(pages) });

test("chữ vẽ ở chế độ ẩn vào phần chữ ẩn, kể cả khi cùng dòng", async () => {
  const source = await readBuilt([
    [
      "Student signs in.",
      ["Fee is 10. ", { invisible: "Hidden note here." }],
      [{ invisible: "A whole hidden line." }],
      "Then leaves.",
    ],
    [[{ invisible: "Only hidden on this page." }]],
  ]);
  assert.deepEqual(
    source.lines.filter((l) => l.text).map((l) => l.text),
    ["Student signs in.", "Fee is 10.", "Then leaves."],
  );
  assert.deepEqual(
    source.lines.filter((l) => l.hidden).map((l) => [l.hidden, l.page]),
    [
      ["Hidden note here.", 1],
      ["A whole hidden line.", 1],
      ["Only hidden on this page.", 2],
    ],
  );
  assert.deepEqual(source.skipped, [
    { path: "trang 2", reason: "chỉ có chữ ẩn" },
  ]);
  const segments = segmentSource(source.lines);
  assert.ok(segments.every((s) => !/idden/.test(s.text)));
  assert.ok(segments.some((s) => s.hiddenText.includes("Hidden note here.")));
});

test("PDF toàn chữ ẩn thì báo rõ; rules PDF bỏ chữ ẩn và trang trống có kể ra", async () => {
  await assert.rejects(readBuilt([[[{ invisible: "Scanned and read." }]]]), {
    code: "UNSUPPORTED_FILE",
    message: /chế độ ẩn/,
  });
  const reader = createDocumentReader();
  const rulesRead = await reader.readText({
    name: "r.pdf",
    bytes: makePdf([
      ["- Use boundary values.", [{ invisible: "Never shown." }]],
      [],
    ]),
  });
  assert.equal(rulesRead.text.trim(), "- Use boundary values.");
  assert.deepEqual(rulesRead.skipped, [
    { path: "trang 2", reason: "không có chữ, có thể là ảnh" },
    { path: "trang 1", reason: "có chữ ẩn, không đọc vào rules" },
  ]);
});

test("đọc PDF quá thời gian cho phép thì dừng giữa các trang", async () => {
  await assert.rejects(
    readPdfPages(makePdf([["a"], ["b"]]), { budgetMs: -1 }),
    { code: "UNSUPPORTED_FILE", message: /quá lâu/ },
  );
});

test("tách chữ ẩn tăng theo độ dài", async () => {
  const reader = createDocumentReader();
  await assertGrows(
    "chữ ẩn",
    (length) =>
      makePdf(
        Array.from({ length: Math.ceil(length / 4_000) }, () =>
          Array.from({ length: 50 }, () => [
            "shown words ".repeat(3),
            { invisible: "hidden words ".repeat(3) },
          ]),
        ),
      ),
    (file) => reader.read({ name: "a.pdf", bytes: new Uint8Array(file) }),
    200_000,
  );
});

test("ảnh trên trang không làm mất việc nhận chữ ẩn phía sau", async () => {
  const source = await createDocumentReader().read({
    name: "a.pdf",
    bytes: makePdf(
      [["Shown line.", ["Then ", { invisible: "hidden after a picture." }]]],
      { image: true },
    ),
  });
  assert.deepEqual(
    source.lines.map((l) => [l.text, l.hidden]),
    [
      ["Shown line.", ""],
      ["Then", "hidden after a picture."],
    ],
  );
});
