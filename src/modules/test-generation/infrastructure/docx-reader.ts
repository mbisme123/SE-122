import { TestGenerationError } from "../domain/errors.ts";
import type { SourceLine } from "../domain/segments.ts";
import { readZip } from "./safe-zip.ts";

const DOCUMENT = "word/document.xml";
const STYLES = "word/styles.xml";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name] ?? whole;
    const code =
      name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

type Token =
  | { text: string }
  | { tag: string; open: boolean; close: boolean; attributes: string };

function* tokens(xml: string): Generator<Token> {
  const pattern = /<([^>]*)>|([^<]+)/g;
  for (const match of xml.matchAll(pattern)) {
    const [, inside, text] = match;
    if (text !== undefined) {
      yield { text };
      continue;
    }
    if (inside!.startsWith("?") || inside!.startsWith("!")) continue;
    const closing = inside!.startsWith("/");
    const selfClosing = inside!.endsWith("/");
    const body = inside!.replace(/^\/|\/$/g, "");
    const space = body.search(/\s/);
    yield {
      tag: space < 0 ? body : body.slice(0, space),
      open: !closing,
      close: closing || selfClosing,
      attributes: space < 0 ? "" : body.slice(space),
    };
  }
}

const attribute = (attributes: string, name: string) =>
  decode(new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1] ?? "");

/** An on/off property such as <w:vanish/> or <w:vanish w:val="0"/>. */
const enabled = (attributes: string) =>
  !/\bw:val="(?:0|false|off)"/.test(attributes);

type Style = { heading: number | null; toc: boolean; hidden: boolean };

function readStyles(xml: string): Map<string, Style> {
  type Raw = { name: string; basedOn: string; hidden: boolean };
  const raw = new Map<string, Raw>();
  let current: Raw | undefined;
  for (const token of tokens(xml)) {
    if ("text" in token) continue;
    if (token.tag === "w:style") {
      if (token.open) {
        current = { name: "", basedOn: "", hidden: false };
        raw.set(attribute(token.attributes, "w:styleId"), current);
      }
      if (token.close) current = undefined;
    } else if (current && token.open) {
      if (token.tag === "w:name")
        current.name = attribute(token.attributes, "w:val");
      else if (token.tag === "w:basedOn")
        current.basedOn = attribute(token.attributes, "w:val");
      else if (token.tag === "w:vanish")
        current.hidden = enabled(token.attributes);
    }
  }
  const styles = new Map<string, Style>();
  for (const [id, style] of raw) {
    let heading: number | null = null;
    let item: Raw | undefined = style;
    for (let depth = 0; item && heading === null && depth < 10; depth++) {
      const level = /^heading ([1-9])$/i.exec(item.name);
      if (level) heading = Number(level[1]);
      item = raw.get(item.basedOn);
    }
    styles.set(id, {
      heading,
      toc: /^toc( |$)/i.test(style.name),
      hidden: style.hidden,
    });
  }
  return styles;
}

type Paragraph = { visible: string; hidden: string; style: string };

/** Removed or duplicated content that a reader never sees as text. */
const IGNORED = new Set(["w:del", "w:moveFrom", "mc:Fallback", "w:instrText"]);

function readBody(xml: string, styles: Map<string, Style>): SourceLine[] {
  const lines: SourceLine[] = [];
  const paragraphs: Paragraph[] = [];
  /** Cells of the table rows being read, outermost first. */
  const rows: { cells: string[]; hidden: string }[] = [];
  let skipping = 0;
  let inProperties = false;
  let inText = false;
  let runHidden = false;

  const push = (visible: string, hidden: string, level: number | null) => {
    const invisible = visible.match(/\p{Cf}+/gu)?.join("") ?? "";
    const text = visible.replace(/\p{Cf}/gu, "").trimEnd();
    lines.push({
      text,
      headingLevel: level,
      hidden: [hidden.trim(), invisible.replaceAll("\u00ad", "")]
        .filter(Boolean)
        .join(" "),
      line: null,
      page: null,
    });
  };
  const append = (value: string) => {
    const paragraph = paragraphs.at(-1);
    if (!paragraph) return;
    if (runHidden || styles.get(paragraph.style)?.hidden)
      paragraph.hidden += value;
    else paragraph.visible += value;
  };

  for (const token of tokens(xml)) {
    if ("text" in token) {
      if (inText && !skipping) append(decode(token.text));
      continue;
    }
    const { tag, open, close, attributes } = token;
    if (IGNORED.has(tag)) {
      // <w:del/> inside properties only marks, it holds nothing.
      if (open && !close) skipping++;
      else if (!open) skipping--;
      continue;
    }
    if (skipping) continue;
    if (tag === "w:p") {
      if (open) paragraphs.push({ visible: "", hidden: "", style: "" });
      if (close) {
        const paragraph = paragraphs.pop();
        if (!paragraph) continue;
        const style = styles.get(paragraph.style);
        if (style?.toc) continue;
        const row = rows.at(-1);
        if (row) {
          const cell = row.cells.length - 1;
          if (cell >= 0 && paragraph.visible.trim())
            row.cells[cell] +=
              `${row.cells[cell] ? " " : ""}${paragraph.visible.trim()}`;
          row.hidden += paragraph.hidden;
        } else if (paragraph.visible.trim() || paragraph.hidden) {
          push(paragraph.visible, paragraph.hidden, style?.heading ?? null);
        } else {
          push("", "", null);
        }
      }
    } else if (tag === "w:tr") {
      if (open) rows.push({ cells: [], hidden: "" });
      if (close) {
        const row = rows.pop();
        if (!row) continue;
        const text = row.cells.join(" | ");
        const outer = rows.at(-1);
        if (outer && outer.cells.length)
          outer.cells[outer.cells.length - 1] += ` ${text}`;
        else if (row.cells.some(Boolean) || row.hidden)
          push(text, row.hidden, null);
      }
    } else if (tag === "w:tc") {
      if (open) rows.at(-1)?.cells.push("");
    } else if (tag === "w:pPr" || tag === "w:rPr") {
      if (tag === "w:pPr") inProperties = open && !close;
    } else if (tag === "w:pStyle" && open) {
      const paragraph = paragraphs.at(-1);
      if (paragraph) paragraph.style = attribute(attributes, "w:val");
    } else if (tag === "w:r") {
      runHidden = false;
    } else if (tag === "w:vanish" && open && !inProperties) {
      runHidden = enabled(attributes);
    } else if (tag === "w:t") {
      inText = open && !close;
    } else if (open && !inProperties) {
      if (tag === "w:tab") append("\t");
      else if (tag === "w:br" || tag === "w:cr") append(" ");
      else if (tag === "w:noBreakHyphen") append("\u2011");
    }
  }
  return lines;
}

export function readDocx(bytes: Uint8Array): SourceLine[] {
  const { files } = readZip(bytes, {
    skip: (path) => (path === DOCUMENT || path === STYLES ? null : "bỏ qua"),
  });
  const read = (name: string) => {
    const content = files.get(name);
    if (!content) return null;
    let xml: string;
    try {
      xml = new TextDecoder("utf-8", { fatal: true }).decode(content);
    } catch {
      throw new TestGenerationError("UNSUPPORTED_FILE", "File Word bị hỏng.");
    }
    if (/<!DOCTYPE/i.test(xml))
      throw new TestGenerationError(
        "UNSUPPORTED_FILE",
        "File Word có khai báo DOCTYPE nên bị từ chối.",
      );
    return xml;
  };
  const body = read(DOCUMENT);
  if (body === null)
    throw new TestGenerationError(
      "UNSUPPORTED_FILE",
      "File không phải tài liệu Word.",
    );
  return readBody(body, readStyles(read(STYLES) ?? ""));
}
