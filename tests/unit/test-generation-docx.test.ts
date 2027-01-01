import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readDocx } from "../../src/modules/test-generation/infrastructure/docx-reader.ts";
import {
  matchScope,
  maskSecrets,
  packSegments,
  parseRulesFile,
  segmentSource,
} from "../../src/modules/test-generation/public.ts";
import { makeDocx, makeZip } from "../fixtures/testgen/zip.ts";

const srs = () =>
  readDocx(new Uint8Array(readFileSync("docs/reports/SRS-DoAn2.docx")));

test("SRS của đồ án: tiêu đề theo tên kiểu, bỏ mục lục, giữ bảng", () => {
  const lines = srs();
  assert.deepEqual(
    [...new Set(lines.map((l) => l.headingLevel).filter(Boolean))].sort(),
    [1, 2, 3],
  );
  assert.ok(lines.some((l) => l.text.includes(" | ")));
  const segments = segmentSource(lines);
  assert.ok(segments.every((s) => s.text.length <= 4000));
  const scope = matchScope(
    segments,
    parseRulesFile(
      readFileSync("public/templates/testgen-rules-mau.md", "utf8"),
    ),
    "srs",
  );
  assert.deepEqual(scope.missingRefs, []);
  const chosen = segments.filter((s) => scope.selected.includes(s.ref));
  assert.equal(chosen.length, 9, chosen.map((s) => s.label).join("\n"));
  // Small enough that one call can answer for every part it was given: with
  // 8,000 characters a real call came back with next to nothing.
  for (const batch of packSegments(chosen))
    assert.ok(
      chosen
        .filter((s) => batch.includes(s.ref))
        .reduce((sum, s) => sum + s.text.length, 0) <= 4_000,
    );
  assert.equal(maskSecrets(chosen.map((s) => s.text).join("\n")).count, 0);
});

const run = (text: string, properties = "") =>
  `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string, style = "") =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${content}</w:p>`;
const style = (id: string, name: string, extra = "") =>
  `<w:style w:styleId="${id}"><w:name w:val="${name}"/>${extra}</w:style>`;

test("chữ ẩn, chữ đã xóa, mục lục, bảng và tên kiểu", () => {
  const lines = readDocx(
    makeDocx(
      p(run("Mục lục 1"), "T1") +
        p(run("Đăng nhập"), "u1") +
        p(
          run("Hiện ") +
            run("BI_AN", "<w:vanish/>") +
            `<w:del w:id="1">${run("DA_XOA")}<w:r><w:delText>DA_XOA</w:delText></w:r></w:del>` +
            run("ra &amp; &#x41;") +
            "<w:r><w:noBreakHyphen/><w:t>01</w:t></w:r>",
        ) +
        `<w:tbl><w:tr><w:tc>${p(run("A"))}${p(run("B"))}</w:tc><w:tc>${p(run("C"))}</w:tc></w:tr></w:tbl>` +
        p(run("Con"), "Kieu"),
      style("u1", "heading 1") +
        style("Kieu", "Tiêu đề riêng", '<w:basedOn w:val="u1"/>') +
        style("T1", "toc 1"),
    ),
  );
  assert.deepEqual(
    lines.map((l) => [l.text, l.headingLevel]),
    [
      ["Đăng nhập", 1],
      ["Hiện ra & A\u201101", null],
      ["A B | C", null],
      ["Con", 1],
    ],
  );
  assert.equal(lines[1]!.hidden, "BI_AN");
});

test("không có kiểu tiêu đề vẫn đọc được", () => {
  const lines = readDocx(makeDocx(p(run("3.2. Quy tắc")) + p(run("Nội dung"))));
  assert.deepEqual(
    lines.map((l) => l.headingLevel),
    [null, null],
  );
});

test("từ chối DOCTYPE và file giả Word", () => {
  for (const bytes of [
    makeDocx('<!DOCTYPE x [<!ENTITY a "b">]>'),
    makeZip([{ name: "a.txt", data: "x" }]),
    new TextEncoder().encode("đổi đuôi từ file chữ thành .docx"),
  ])
    assert.throws(() => readDocx(bytes), { code: "UNSUPPORTED_FILE" });
});
