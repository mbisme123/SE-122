import { TestGenerationError } from "../domain/errors.ts";

/**
 * The XML a Word file holds, read in one pass. Anything that is not well
 * formed refuses the file, so a damaged document never yields part of its
 * text. There is no DOCTYPE and so no entities of its own.
 */
export type XmlToken =
  | { text: string }
  | {
      tag: string;
      open: boolean;
      close: boolean;
      attributes: ReadonlyMap<string, string>;
    };

const MAX_DEPTH = 500;

const broken = (): never => {
  throw new TestGenerationError("UNSUPPORTED_FILE", "File Word bị hỏng.");
};

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const ENTITY = /&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g;
const LOOSE = /&(?!(?:#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);)/;

function decode(text: string): string {
  if (!text.includes("&")) return text;
  if (LOOSE.test(text)) broken();
  return text.replace(ENTITY, (_whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name]!;
    const code =
      name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : broken();
  });
}

const NAME = String.raw`[^\s/<>"'=!?&]{1,200}`;
const OPEN = new RegExp(`<(${NAME})`, "y");
const CLOSE = new RegExp(String.raw`</(${NAME})\s*>`, "y");
const ATTRIBUTE = new RegExp(
  String.raw`\s+(${NAME})\s*=\s*(?:"([^<"]*)"|'([^<']*)')`,
  "y",
);
const END = /\s*(\/?)>/y;
const NONE: ReadonlyMap<string, string> = new Map();

export function* readXml(xml: string): Generator<XmlToken> {
  const stack: string[] = [];
  let roots = 0;
  let at = xml.charCodeAt(0) === 0xfeff ? 1 : 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(xml);
    if (found) at = pattern.lastIndex;
    return found;
  };
  const past = (end: string, from: number) => {
    const found = xml.indexOf(end, from);
    if (found < 0) broken();
    at = found + end.length;
    return found;
  };
  while (at < xml.length) {
    if (xml[at] !== "<") {
      const next = xml.indexOf("<", at);
      const text = xml.slice(at, next < 0 ? xml.length : next);
      at += text.length;
      if (stack.length) yield { text: decode(text) };
      else if (text.trim()) broken();
    } else if (xml.startsWith("<!--", at)) past("-->", at + 4);
    else if (xml.startsWith("<![CDATA[", at)) {
      if (!stack.length) broken();
      const start = at + 9;
      const end = past("]]>", start);
      yield { text: xml.slice(start, end) };
    } else if (xml.startsWith("<?", at)) past("?>", at + 2);
    else if (xml.startsWith("</", at)) {
      const tag = match(CLOSE)?.[1];
      if (!tag || stack.pop() !== tag) broken();
      yield { tag: tag!, open: false, close: true, attributes: NONE };
    } else {
      const tag = match(OPEN)?.[1] ?? broken();
      let attributes: Map<string, string> | undefined;
      for (let found = match(ATTRIBUTE); found; found = match(ATTRIBUTE)) {
        attributes ??= new Map();
        if (attributes.has(found[1]!)) broken();
        attributes.set(found[1]!, decode(found[2] ?? found[3]!));
      }
      const end = match(END) ?? broken();
      if (!stack.length && ++roots > 1) broken();
      const close = end[1] === "/";
      if (!close && stack.push(tag) > MAX_DEPTH) broken();
      yield { tag, open: true, close, attributes: attributes ?? NONE };
    }
  }
  if (stack.length || roots !== 1) broken();
}
