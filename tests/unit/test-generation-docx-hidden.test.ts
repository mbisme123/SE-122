import assert from "node:assert/strict";
import { test } from "node:test";
import { readDocx } from "../../src/modules/test-generation/infrastructure/docx-reader.ts";
import { makeDocx, makeZip } from "../fixtures/testgen/zip.ts";

const run = (text: string, properties = "") =>
  `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string, style = "") =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}${content}</w:p>`;
const style = (id: string, inner: string, extra = "") =>
  `<w:style w:styleId="${id}"${extra}><w:name w:val="${id}"/>${inner}</w:style>`;
const HIDE = "<w:rPr><w:vanish/></w:rPr>";
const use = (id: string) => `<w:rStyle w:val="${id}"/>`;
const read = (body: string, styles = "") => {
  const lines = readDocx(makeDocx(body, styles));
  return {
    visible: lines.map((line) => line.text).join("\n"),
    hidden: lines.map((line) => line.hidden).join(""),
  };
};

test("chữ ẩn qua kiểu ký tự, kiểu đoạn và kế thừa", () => {
  const styles =
    style("Note", HIDE) +
    style("Child", '<w:basedOn w:val="Note"/>') +
    style(
      "Show",
      '<w:basedOn w:val="Note"/><w:rPr><w:vanish w:val="0"/></w:rPr>',
    ) +
    style("ParaHide", HIDE);
  const result = read(
    p(run("A ") + run("KY_TU ", use("Note")) + run("KE_THUA", use("Child"))) +
      p(run("DOAN_AN"), "ParaHide") +
      p(
        run("B ", use("Show")) + run("C", '<w:vanish w:val="false"/>'),
        "ParaHide",
      ) +
      p(run("D", use("Note")), "ParaHide"),
    styles,
  );
  // A style set to false does not switch a toggle back off: "B" stays hidden.
  assert.equal(result.visible.replace(/\n+/g, "\n"), "A\nC\nD");
  for (const word of ["KY_TU", "KE_THUA", "DOAN_AN", "B"])
    assert.ok(result.hidden.includes(word), word);
});

test("docDefaults và kiểu mặc định; định dạng cũ trong theo dõi thay đổi bị bỏ", () => {
  const defaults =
    "<w:docDefaults><w:rPrDefault><w:rPr><w:vanish/></w:rPr></w:rPrDefault></w:docDefaults>";
  assert.equal(read(p(run("MAC_DINH")), defaults).hidden, "MAC_DINH");
  assert.equal(
    read(p(run("Hiện", '<w:vanish w:val="0"/>')), defaults).visible,
    "Hiện",
  );
  assert.equal(
    read(
      p(run("THEO_KIEU")),
      style("Normal", HIDE, ' w:type="paragraph" w:default="1"'),
    ).hidden,
    "THEO_KIEU",
  );
  const old = read(
    p(
      run(
        "Vẫn hiện",
        '<w:rPrChange w:id="1"><w:rPr><w:vanish/></w:rPr></w:rPrChange>',
      ),
    ),
  );
  assert.equal(old.visible, "Vẫn hiện");
});

const docx = (document: string, styles?: string) =>
  makeZip([
    { name: "word/document.xml", data: document },
    ...(styles === undefined
      ? []
      : [{ name: "word/styles.xml", data: styles }]),
  ]);
const GOOD =
  "<w:document><w:body><w:p><w:r><w:t>Chữ</w:t></w:r></w:p></w:body></w:document>";

test("XML hỏng bị từ chối, không trả một phần chữ", () => {
  const bad = [
    GOOD.slice(0, GOOD.indexOf("</w:body>")),
    GOOD.replace("</w:t>", "</w:r>"),
    GOOD.replace("<w:p>", "<w:p w:x=1>"),
    GOOD.replace("<w:p>", '<w:p w:x="1" w:x="2">'),
    GOOD.replace("<w:p>", "<w:p <w:q>"),
    `${GOOD}<w:extra/>`,
    `${GOOD}rác`,
    GOOD.replace("Chữ", "a & b"),
    GOOD.replace("Chữ", "a < b"),
    GOOD.replace("<w:body>", "<w:body><!-- chưa đóng"),
    "",
  ];
  for (const xml of bad)
    assert.throws(() => readDocx(docx(xml)), { code: "UNSUPPORTED_FILE" }, xml);
  assert.throws(() => readDocx(docx(GOOD, "<w:styles><w:style></w:styles>")), {
    code: "UNSUPPORTED_FILE",
  });
});

test("XML hợp lệ: thuộc tính nháy đơn, dấu > trong thuộc tính, chú thích, CDATA", () => {
  const lines = readDocx(
    docx(
      `\uFEFF<?xml version='1.0'?><!-- a > b --><w:document><w:body x="a>b"><w:p><w:pPr><w:pStyle w:val='H'/></w:pPr><w:r><w:t><![CDATA[1 < 2]]></w:t></w:r></w:p></w:body></w:document>`,
      "<w:styles><w:style w:styleId='H'><w:name w:val='heading 1'/></w:style></w:styles>",
    ),
  );
  assert.deepEqual(
    lines.map((line) => [line.text, line.headingLevel]),
    [["1 < 2", 1]],
  );
});

test("hai phần XML có giới hạn kích thước riêng", () => {
  const padded = (xml: string, bytes: number) =>
    xml.replace("</w:", `${" ".repeat(bytes)}</w:`);
  assert.throws(() => readDocx(docx(padded(GOOD, 20 * 1024 * 1024))), {
    code: "FILE_TOO_LARGE",
  });
  assert.throws(
    () =>
      readDocx(docx(GOOD, padded("<w:styles></w:styles>", 4 * 1024 * 1024))),
    { code: "FILE_TOO_LARGE" },
  );
});

test("file bất thường được đọc hoặc từ chối trong vài giây", () => {
  const body = (inner: string) =>
    `<w:document><w:body>${inner}</w:body></w:document>`;
  const fill = (unit: string) => unit.repeat(Math.floor(19e6 / unit.length));
  const chain = Array.from(
    { length: 20_000 },
    (_, i) =>
      `<w:style w:styleId="s${i}"><w:basedOn w:val="s${i + 1}"/></w:style>`,
  ).join("");
  const cases: [string, string, string?][] = [
    ["nhiều đoạn rỗng", body(fill("<w:p/>"))],
    ["khoảng trắng trong thẻ", body(`<w:p${" ".repeat(19e6)}x>`)],
    ["thẻ không đóng", body(fill("<a b='1'"))],
    ["lồng quá sâu", body(fill("<a>"))],
    ["nhiều thuộc tính", body(`<w:p ${fill("a ")}/>`)],
    ["chuỗi kế thừa dài", GOOD, `<w:styles>${chain}</w:styles>`],
  ];
  for (const [name, document, styles] of cases) {
    const started = Date.now();
    try {
      assert.ok(readDocx(docx(document, styles)).length < 10);
    } catch (error) {
      assert.equal((error as { code?: string }).code, "UNSUPPORTED_FILE", name);
    }
    assert.ok(Date.now() - started < 5000, `${name}: ${Date.now() - started}`);
  }
});

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT = "http://purl.oclc.org/ooxml/wordprocessingml/main";

test("phần tử Word được nhận theo namespace, không theo tiền tố", () => {
  for (const uri of [W, STRICT])
    for (const prefix of ["x", ""]) {
      const q = (name: string) => (prefix ? `${prefix}:${name}` : name);
      // Attributes never take the default namespace, so they need a prefix.
      const a = (name: string) => `${prefix || "w"}:${name}`;
      const ns = prefix
        ? `xmlns:${prefix}="${uri}"`
        : `xmlns="${uri}" xmlns:w="${uri}"`;
      const lines = readDocx(
        docx(
          `<${q("document")} ${ns}><${q("body")}><${q("p")}><${q("pPr")}><${q("pStyle")} ${a("val")}="H"/></${q("pPr")}><${q("r")}><${q("t")}>Tiêu đề</${q("t")}></${q("r")}><${q("r")}><${q("rPr")}><${q("vanish")}/></${q("rPr")}><${q("t")}>AN</${q("t")}></${q("r")}></${q("p")}></${q("body")}></${q("document")}>`,
          `<${q("styles")} ${ns}><${q("style")} ${a("styleId")}="H"><${q("name")} ${a("val")}="heading 1"/></${q("style")}></${q("styles")}>`,
        ),
      );
      assert.deepEqual(
        lines.map((line) => [line.text, line.hidden, line.headingLevel]),
        [["Tiêu đề", "AN", 1]],
        `${uri} ${prefix}`,
      );
    }
});

test("tiền tố w trỏ tới namespace khác thì không phải chữ của Word", () => {
  const lines = readDocx(
    docx(
      `<d:document xmlns:d="${W}" xmlns:w="urn:khac"><d:body><d:p><d:r><d:t>Chữ thật</d:t></d:r></d:p><w:p><w:r><w:t>KHAC</w:t></w:r></w:p></d:body></d:document>`,
    ),
  );
  assert.deepEqual(
    lines.map((line) => line.text),
    ["Chữ thật"],
  );
});
