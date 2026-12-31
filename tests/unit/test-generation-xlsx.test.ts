import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip } from "../../src/modules/test-generation/infrastructure/safe-zip.ts";
import { writeXlsx } from "../../src/modules/test-generation/infrastructure/xlsx-writer.ts";

test("đủ trang và cột, mọi ô là chữ, ký tự lạ được xử lý", () => {
  const long = "a".repeat(40_000);
  const bytes = writeXlsx([
    {
      name: "Test case",
      widths: [10, 10],
      rows: [
        ["Mã", "Tên"],
        ["=1+1", '<b>&"\u0001_x0041_'],
        ["+2", long],
      ],
    },
    { name: "Độ phủ", widths: [10], rows: [["@x"]] },
  ]);
  const { files } = readZip(bytes, { skip: () => null });
  const text = (name: string) => new TextDecoder().decode(files.get(name));
  const sheet = text("xl/worksheets/sheet1.xml");
  assert.match(sheet, /t="inlineStr"[^>]*><is><t[^>]*>=1\+1</);
  assert.ok(sheet.includes("&lt;b&gt;&amp;&quot;_x005F_x0041_<"));
  assert.ok(!sheet.includes("<f>"));
  assert.ok(sheet.includes("đã cắt vì ô quá dài"));
  assert.ok(!sheet.includes("a".repeat(32_768)));
  assert.match(text("xl/workbook.xml"), /name="Độ phủ"/);
  assert.ok(files.has("xl/worksheets/sheet2.xml"));
});
