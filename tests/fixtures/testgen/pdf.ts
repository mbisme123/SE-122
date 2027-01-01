/** A line, or its runs; an `invisible` run is drawn in rendering mode 3. */
export type PdfText = string | readonly (string | { invisible: string })[];

const literal = (text: string) => `(${text.replace(/[\\()]/g, "\\$&")}) Tj`;
const show = (line: PdfText) =>
  (typeof line === "string" ? [line] : line)
    .map((run) =>
      typeof run === "string"
        ? literal(run)
        : `3 Tr ${literal(run.invisible)} 0 Tr`,
    )
    .join(" ");

/** A small PDF built by hand in Helvetica, one baseline per line. */
export function makePdf(
  pages: readonly (readonly PdfText[])[],
  options: { size?: number; image?: boolean } = {},
): Uint8Array {
  // A one-pixel picture drawn before the text, as a logo would be.
  const image = options.image
    ? "q 20 0 0 20 72 760 cm BI /W 1 /H 1 /CS /G /BPC 8 ID x EI Q\n"
    : "";
  const size = options.size ?? 10;
  const objects: string[] = [
    "",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const ids: number[] = [];
  for (const lines of pages) {
    const page = objects.length + 1;
    ids.push(page);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 ${Math.max(792, 80 + lines.length * 12)}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`,
    );
    const height = Math.max(792, 80 + lines.length * 12);
    const drawn = lines
      .map(
        (line, index) =>
          `BT /F1 ${size} Tf 72 ${height - 90 - index * 12} Td ${show(line)} ET`,
      )
      .join("\n");
    const commands = image + drawn;
    objects.push(
      `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`,
    );
  }
  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[1] = `<< /Type /Pages /Count ${ids.length} /Kids [${ids.map((id) => `${id} 0 R`).join(" ")}] >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "ascii"));
}
