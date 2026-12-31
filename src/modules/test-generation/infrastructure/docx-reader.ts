import { TestGenerationError } from "../domain/errors.ts";
import type { SourceLine } from "../domain/segments.ts";
import { readZip } from "./safe-zip.ts";
import { readXml, type XmlToken } from "./xml.ts";

const damaged = (): never => {
  throw new TestGenerationError("UNSUPPORTED_FILE", "File Word bị hỏng.");
};

const DOCUMENT = "word/document.xml";
const STYLES = "word/styles.xml";

/** Each XML part has its own ceiling, far above any real document. */
const PART_LIMITS: Record<string, number> = {
  [DOCUMENT]: 20 * 1024 * 1024,
  [STYLES]: 4 * 1024 * 1024,
};
/** Word itself stops basedOn chains long before this. */
const MAX_CHAIN = 50;

type Attributes = ReadonlyMap<string, string>;
const attribute = (attributes: Attributes, name: string) =>
  attributes.get(name) ?? "";

/** An on/off property such as <w:vanish/> or <w:vanish w:val="0"/>. */
const enabled = (attributes: Attributes) =>
  !["0", "false", "off"].includes(attribute(attributes, "w:val"));

/** Formatting as it was before a tracked change, not as it is. */
const OLD_FORMATTING = new Set(["w:rPrChange", "w:pPrChange"]);

type Style = {
  heading: number | null;
  toc: boolean;
  /** undefined: neither the style nor what it is based on says. */
  hidden: boolean | undefined;
};
type Styles = {
  byId: Map<string, Style>;
  hiddenByDefault: boolean;
  paragraph: string;
  character: string;
};

function readStyles(xml: string | null): Styles {
  type Raw = { name: string; basedOn: string; hidden: boolean | undefined };
  const raw = new Map<string, Raw>();
  const result: Styles = {
    byId: new Map(),
    hiddenByDefault: false,
    paragraph: "",
    character: "",
  };
  let current: Raw | undefined;
  let ignored = 0;
  let inDefaults = false;
  for (const token of xml === null ? [] : wordTokens(xml)) {
    if ("text" in token) continue;
    const { tag, open, close, attributes } = token;
    // Paragraph mark and table formatting say nothing about the text.
    if (OLD_FORMATTING.has(tag) || tag === "w:pPr" || tag === "w:tblStylePr") {
      ignored += Number(open) - Number(close);
      continue;
    }
    if (ignored) continue;
    if (tag === "w:rPrDefault") inDefaults = open && !close;
    else if (tag === "w:style") {
      if (open) {
        current = { name: "", basedOn: "", hidden: undefined };
        const id = attribute(attributes, "w:styleId");
        raw.set(id, current);
        if (["1", "true", "on"].includes(attribute(attributes, "w:default"))) {
          const type = attribute(attributes, "w:type");
          if (type === "paragraph") result.paragraph = id;
          if (type === "character") result.character = id;
        }
      }
      if (close) current = undefined;
    } else if (open) {
      if (tag === "w:vanish") {
        if (current) current.hidden = enabled(attributes);
        else if (inDefaults) result.hiddenByDefault = enabled(attributes);
      } else if (current && tag === "w:name")
        current.name = attribute(attributes, "w:val");
      else if (current && tag === "w:basedOn")
        current.basedOn = attribute(attributes, "w:val");
    }
  }
  for (const [id, style] of raw) {
    let heading: number | null = null;
    let hidden: boolean | undefined;
    let item: Raw | undefined = style;
    for (let depth = 0; item; depth++) {
      if (depth >= MAX_CHAIN) damaged();
      const level = /^heading ([1-9])$/i.exec(item.name);
      if (level && heading === null) heading = Number(level[1]);
      hidden ??= item.hidden;
      item = raw.get(item.basedOn);
    }
    result.byId.set(id, {
      heading,
      toc: /^toc( |$)/i.test(style.name),
      hidden,
    });
  }
  return result;
}

type Paragraph = { visible: string; hidden: string; style: string };

/** Elements are known by namespace; the prefix is the writer's choice. */
const PREFIXES: Record<string, string> = {
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "w",
  "http://purl.oclc.org/ooxml/wordprocessingml/main": "w",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
};
/** A real part declares a few dozen; more would make every element costly. */
const MAX_NAMESPACES = 200;

/** readXml with Word's own names rewritten to "w:" and "mc:". */
function* wordTokens(xml: string): Generator<XmlToken> {
  const scopes: ReadonlyMap<string, string>[] = [new Map()];
  for (const token of readXml(xml)) {
    if ("text" in token) {
      yield token;
      continue;
    }
    let scope = scopes.at(-1)!;
    if (token.open) {
      let declared: Map<string, string> | undefined;
      for (const [name, uri] of token.attributes)
        if (name === "xmlns" || name.startsWith("xmlns:")) {
          declared ??= new Map(scope);
          declared.set(name.slice(6), uri);
          if (declared.size > MAX_NAMESPACES) damaged();
        }
      scope = declared ?? scope;
      scopes.push(scope);
    }
    const known = (name: string, element: boolean) => {
      const colon = name.indexOf(":");
      // An attribute without a prefix is in no namespace.
      if (colon < 0 && !element) return name;
      const prefix = name.slice(0, Math.max(0, colon));
      const uri = scope.get(prefix);
      if (uri === undefined) return name;
      const canonical = PREFIXES[uri];
      if (canonical) return `${canonical}:${name.slice(colon + 1)}`;
      return prefix === "w" || prefix === "mc" ? `other-${name}` : name;
    };
    yield {
      ...token,
      tag: known(token.tag, true),
      attributes: token.attributes.size
        ? new Map(
            [...token.attributes].map(([name, value]) => [
              known(name, false),
              value,
            ]),
          )
        : token.attributes,
    };
    if (token.close) scopes.pop();
  }
}

/** Removed, duplicated or former content that a reader never sees as text. */
const IGNORED = new Set([
  "w:del",
  "w:moveFrom",
  "mc:Fallback",
  "w:instrText",
  ...OLD_FORMATTING,
]);

function readBody(xml: string, styles: Styles): SourceLine[] {
  const lines: SourceLine[] = [];
  const paragraphs: Paragraph[] = [];
  /** Cells of the table rows being read, outermost first. */
  const rows: { cells: string[]; hidden: string }[] = [];
  let skipping = 0;
  let inProperties = false;
  let inText = false;
  /** What the current run says about itself. */
  let runHidden: boolean | undefined;
  let runStyle = "";

  const isHidden = (paragraphStyle: string) => {
    if (runHidden !== undefined) return runHidden;
    const character = styles.byId.get(runStyle || styles.character)?.hidden;
    const paragraph = styles.byId.get(
      paragraphStyle || styles.paragraph,
    )?.hidden;
    // vanish is a toggle: set by both kinds of style it cancels out.
    if (character !== undefined && paragraph !== undefined)
      return character !== paragraph;
    return character ?? paragraph ?? styles.hiddenByDefault;
  };
  const push = (visible: string, hidden: string, level: number | null) => {
    const invisible = visible.match(/\p{Cf}+/gu)?.join("") ?? "";
    const text = visible.replace(/\p{Cf}/gu, "").trimEnd();
    // One empty line separates as well as many do.
    if (!text && !hidden && !invisible && lines.at(-1)?.text === "") return;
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
    if (isHidden(paragraph.style)) paragraph.hidden += value;
    else paragraph.visible += value;
  };

  for (const token of wordTokens(xml)) {
    if ("text" in token) {
      if (inText && !skipping) append(token.text);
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
        const style = styles.byId.get(paragraph.style);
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
      runHidden = undefined;
      runStyle = "";
    } else if (tag === "w:rStyle" && open && !inProperties) {
      runStyle = attribute(attributes, "w:val");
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
    skip: (path, size) => {
      const limit = PART_LIMITS[path];
      if (limit === undefined) return "bỏ qua";
      if (size > limit)
        throw new TestGenerationError(
          "FILE_TOO_LARGE",
          "Phần nội dung của file Word quá lớn. Hãy tách file.",
        );
      return null;
    },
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
  return readBody(body, readStyles(read(STYLES)));
}
