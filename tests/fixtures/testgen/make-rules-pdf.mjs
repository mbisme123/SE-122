// Prints the sample rules to PDF, the way a person would export them from an
// editor: bold headings, "•" bullets, wrapped lines indented.
// Run from the repository root: node tests/fixtures/testgen/make-rules-pdf.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const escape = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const body = readFileSync("public/templates/testgen-rules-mau.md", "utf8")
  .split(/\r?\n/)
  // Quoted notes are a Markdown habit; an exported document has none.
  .filter((line) => line.trim() && !line.startsWith(">"))
  .map((line) => {
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    if (heading)
      return `<h${heading[1].length}>${escape(heading[2])}</h${heading[1].length}>`;
    return line.startsWith("- ")
      ? `<p class="bullet">• ${escape(line.slice(2))}</p>`
      : `<p>${escape(line)}</p>`;
  })
  .join("\n");

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(
  `<meta charset="utf-8"><title>Quy tắc</title><style>
    body { font: 12pt "Times New Roman", serif }
    p.bullet { margin: 4px 0 4px 24px; text-indent: -10px }
  </style>${body}`,
);
writeFileSync(
  "tests/fixtures/testgen/rules-mau.pdf",
  await page.pdf({
    format: "A4",
    margin: { top: "2cm", bottom: "2cm", left: "2cm", right: "2cm" },
  }),
);
await browser.close();
