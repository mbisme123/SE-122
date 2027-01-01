import {
  TESTGEN_LIMITS,
  type ParsedRules,
  type ScopeModule,
  type SourceKind,
} from "../../../contracts/test-generation.ts";
import { moduleOf } from "./rules-file.ts";
import { cutText, normalizeForMatch, plain } from "./text.ts";

export type SourceLine = {
  text: string;
  headingLevel: number | null;
  /** Text a reader of the document does not see. */
  hidden: string;
  line: number | null;
  page: number | null;
};
export type Segment = {
  ref: string;
  label: string;
  text: string;
  hiddenText: string;
  /** Hidden text was longer than is kept. */
  hiddenCut?: boolean;
  startLine: number | null;
  endLine: number | null;
  page: number | null;
};

type Block = { label: string; lines: SourceLine[]; headingOnly: boolean };

/** Multi-level numbers and requirement codes; "1." alone is usually a step. */
export const PLAIN_HEADING =
  /^\s*(?:\d+(?:\.\d+)+\.?\s+\S|(?:UC|FR|NFR|REQ|BR)[-\u2010-\u2015 ]?\d+\b)/u;

/**
 * Code is cut between blocks that start at the left margin, so a function
 * stays whole when it fits. Labels are "file:first-last".
 */
export function segmentCode(
  lines: readonly SourceLine[],
  name: string,
): Segment[] {
  const blocks: SourceLine[][] = [];
  let previous = "";
  for (const line of lines) {
    const starts =
      /^[^\s})\]]/.test(line.text) &&
      (!previous.trim() || /^[}\])]/.test(previous));
    if (starts || !blocks.length) blocks.push([]);
    blocks.at(-1)!.push(line);
    previous = line.text;
  }
  const groups: SourceLine[][] = [];
  let size = 0;
  for (const block of blocks) {
    const length = block.reduce((sum, line) => sum + line.text.length + 1, 0);
    if (!groups.length || size + length > TESTGEN_LIMITS.segmentChars) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(...block);
    size += length;
  }
  const parts = groups.flatMap((group) => split(group, false));
  return toSegments(
    parts.map((part) => ({ part, label: "" })),
    (part) => `${name}:${part[0]!.line}-${part.at(-1)!.line}`,
  );
}

export function segmentSource(lines: readonly SourceLine[]): Segment[] {
  const structured = lines.some((line) => line.headingLevel !== null);
  const blocks: Block[] = [];
  const path: { level: number; title: string }[] = [];
  let block: Block = { label: "", lines: [], headingOnly: false };
  const close = () => {
    if (block.lines.some((line) => line.text.trim() || line.hidden))
      blocks.push(block);
  };
  for (const line of lines) {
    const title = line.text.trim();
    const isHeading = structured
      ? line.headingLevel !== null && title !== ""
      : PLAIN_HEADING.test(line.text);
    if (isHeading) {
      if (structured) {
        while (path.length && path.at(-1)!.level >= line.headingLevel!)
          path.pop();
        path.push({ level: line.headingLevel!, title });
      }
      close();
      block = {
        label: structured ? path.map((item) => item.title).join(" > ") : title,
        lines: [line],
        headingOnly: true,
      };
      continue;
    }
    block.lines.push(line);
    if (title) block.headingOnly = false;
  }
  close();

  // A heading with nothing under it travels with what follows it.
  const merged: Block[] = [];
  let carried: SourceLine[] = [];
  for (const [index, item] of blocks.entries()) {
    if (item.headingOnly && index < blocks.length - 1) {
      carried.push(...item.lines);
      continue;
    }
    merged.push({ ...item, lines: [...carried, ...item.lines] });
    carried = [];
  }

  return toSegments(
    merged.flatMap((item) =>
      split(item.lines, !structured && !item.label).map((part) => ({
        part,
        label: item.label,
      })),
    ),
    (_part, text) => text.split("\n")[0]!.trim(),
  );
}

function toSegments(
  parts: readonly { part: SourceLine[]; label: string }[],
  fallbackLabel: (part: SourceLine[], text: string) => string,
): Segment[] {
  const segments: Segment[] = [];
  for (const { part, label } of parts) {
    const text = part
      .map((line) => line.text)
      .join("\n")
      .replace(/^\s*\n|\s+$/g, "");
    const hiddenText = part
      .map((line) => line.hidden)
      .filter(Boolean)
      .join("\n");
    if (!text && !hiddenText) continue;
    const numbered = part.filter((line) => line.line !== null);
    segments.push({
      ref: `S${String(segments.length + 1).padStart(3, "0")}`,
      label: cutText(label || fallbackLabel(part, text), 300),
      text,
      hiddenText: cutText(hiddenText, TESTGEN_LIMITS.segmentChars),
      hiddenCut: hiddenText.length > TESTGEN_LIMITS.segmentChars,
      startLine: numbered[0]?.line ?? null,
      endLine: numbered.at(-1)?.line ?? null,
      page: part.find((line) => line.page !== null)?.page ?? null,
    });
  }
  return segments;
}

/** Cuts at line boundaries; with no structure, prefers blank lines. */
function split(
  lines: readonly SourceLine[],
  atBlankLines: boolean,
): SourceLine[][] {
  const max = TESTGEN_LIMITS.segmentChars;
  const parts: SourceLine[][] = [];
  let part: SourceLine[] = [];
  let size = 0;
  const flush = () => {
    if (part.length) parts.push(part);
    part = [];
    size = 0;
  };
  for (const line of lines) {
    if (atBlankLines && !line.text.trim()) {
      if (size >= max / 4) flush();
    }
    let start = 0;
    do {
      const piece =
        line.text.length <= max
          ? line
          : { ...line, text: cutText(line.text.slice(start), max) };
      start += piece.text.length;
      if (size + piece.text.length + 1 > max) flush();
      part.push(piece);
      size += piece.text.length + 1;
    } while (start < line.text.length);
  }
  flush();
  return parts;
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function mentions(label: string, ref: string): boolean {
  const pattern = /^\d/.test(ref)
    ? `^${escape(ref)}(?!\\.?\\d)`
    : `(?<![\\p{L}\\p{N}])${escape(ref)}(?![\\p{N}])`;
  const regex = new RegExp(pattern, "iu");
  return label.split(" > ").some((part) => regex.test(normalizeForMatch(part)));
}

/** The name as whole words in a heading. */
function names(label: string, name: string): boolean {
  const wanted = plain(name).replace(/[.;:,]+$/, "");
  return (
    !!wanted &&
    new RegExp(
      `(?<![\\p{L}\\p{N}])${escape(wanted)}(?![\\p{L}\\p{N}])`,
      "u",
    ).test(plain(label))
  );
}

/** By its section codes when it has any, otherwise by its name. */
const covers = (module: ScopeModule, label: string) =>
  module.refs.length
    ? module.refs.some((ref) => mentions(label, ref))
    : names(label, module.name);

/**
 * A code segment is labelled "folder/file.ts:first-last". A document heading
 * may look the same, so only what is known to be code is read as a path.
 */
const CODE_LABEL = /:\d+-\d+$/;

/** The words of each folder and of the file name in a code path. */
function pathParts(label: string, kind: SourceKind): string[] {
  return kind === "code" && CODE_LABEL.test(label)
    ? label
        .replace(CODE_LABEL, "")
        .replace(/\.[^./]*$/, "")
        .split("/")
        .map((part) =>
          plain(
            part
              .replace(/(?<=[\p{Ll}\d])(?=\p{Lu})/gu, " ")
              .replace(/[_\-.\\]+/g, " "),
          ),
        )
    : [];
}

/** Whether one folder or file, or several in a row, are exactly the name. */
function inPath(parts: readonly string[], name: string): boolean {
  const wanted = plain(name).replace(/[.;:,]+$/, "");
  return parts.some((_, from) =>
    parts
      .slice(from)
      .some(
        (__, more) => parts.slice(from, from + more + 1).join(" ") === wanted,
      ),
  );
}

/**
 * What numbers a heading. The number is taken whole ("3.1" is never cut to
 * "3." and "1"), and only then what follows it is looked at.
 */
const NUMBERING =
  /^(?:(?:chương|mục|phần)\s+(?:\d+(?:\.\d+)*(?!\.?\d)|[ivxlc]+(?![\p{L}\p{N}]))(?:\s*[.):-])?|\d+(?:\.\d+)*(?!\.?\d)(?:\s*[.):-]|(?=\s))|[ivxlc]+\s*[.):-](?=\s))\s*/iu;

/** Brackets that hold nothing but codes, which say where a part comes from. */
const CODE = String.raw`\p{L}{1,8}-\d+(?:\.\d+)*`;
const BRACKETED_CODES = new RegExp(
  String.raw`\s*\(\s*${CODE}(?:\s*(?:[,;/&-]|và)\s*${CODE})*\s*\)`,
  "giu",
);

const unmarked = (title: string) =>
  normalizeForMatch(title).replace(/\*\*|__|[*`]/g, "");

/** A title or a name without its codes; other words in brackets tell apart. */
const bare = (title: string) =>
  plain(
    unmarked(title)
      .replace(BRACKETED_CODES, "")
      .replace(/^(?:\p{L}{1,8}-\d+(?:\.\d+)*\s*[.:-]?\s*)+/u, "")
      .replace(/[\s.;:,]+$/u, "")
      .replace(/^(?:(?:module|chức năng|phân hệ)\s+)+/iu, ""),
  );

/**
 * Whether a heading above the part, or its folder or file, is the name. A title
 * is read with and without its number, for names that open with one.
 */
function bears(label: string, name: string, kind: SourceKind): boolean {
  const path = pathParts(label, kind);
  if (path.length) return inPath(path, name);
  const wanted = bare(name);
  return (
    !!wanted &&
    label
      .split(" > ")
      .some((title) =>
        [title, unmarked(title).replace(NUMBERING, "")].some(
          (read) => bare(read) === wanted,
        ),
      )
  );
}

/** Whether the document itself speaks of a name, in a heading or a path. */
export function speaksOf(
  segments: readonly Segment[],
  modules: readonly ScopeModule[],
  kind: SourceKind,
) {
  return (name: string) =>
    modules.some((module) => plain(module.name) === plain(name)) ||
    // One syllable is too little to go by.
    (name.trim().includes(" ") &&
      segments.some(
        (s) => names(s.label, name) || inPath(pathParts(s.label, kind), name),
      ));
}

export function matchScope(
  segments: readonly Segment[],
  rules: ParsedRules,
  kind: SourceKind,
) {
  const exclusions = rules.excludedModules.map((text) => ({
    text,
    module: moduleOf(text),
  }));
  // Bearing the name exactly only narrows what holds it: a heading is never
  // left out unless the name is written in it. A code path needs no such thing.
  const bearing = (module: ScopeModule, label: string) =>
    (pathParts(label, kind).length > 0 || covers(module, label)) &&
    bears(label, module.name, kind);
  // A name that a heading or a folder bears exactly means that one and what is
  // under it, not every longer name beside it.
  const borne = new Set(
    exclusions
      .map((item) => item.module)
      // A line with section codes goes by those alone.
      .filter(
        (module) =>
          !module.refs.length && segments.some((s) => bearing(module, s.label)),
      )
      .map((module) => module.name),
  );
  const asked = (module: ScopeModule, label: string) =>
    covers(module, label) ||
    (!module.refs.length && inPath(pathParts(label, kind), module.name));
  // A module asked for by a fuller name wins, as does the same name where only
  // the path speaks.
  const leaves = (module: ScopeModule, label: string) => {
    if (module.refs.length) return covers(module, label);
    const left = borne.has(module.name)
      ? bearing(module, label)
      : covers(module, label);
    if (!left) return false;
    const written = covers(module, label);
    return !rules.modules.some(
      (wanted) =>
        names(wanted.name, module.name) &&
        !(written && plain(wanted.name) === plain(module.name)) &&
        asked(wanted, label),
    );
  };
  const excluded = segments
    .filter((s) => exclusions.some((item) => leaves(item.module, s.label)))
    .map((s) => s.ref);
  const out = new Set(excluded);
  const matched = segments.filter((s) =>
    rules.modules.some((module) => covers(module, s.label)),
  );
  // Nothing recognised: leave every segment to the reader to untick.
  const included = matched.length ? matched : segments;
  const refs = [...new Set(rules.modules.flatMap((module) => module.refs))];
  return {
    selected: included.map((s) => s.ref).filter((ref) => !out.has(ref)),
    excluded,
    missingRefs: refs.filter(
      (ref) => !segments.some((segment) => mentions(segment.label, ref)),
    ),
    unmatched: rules.modules
      .filter(
        (module) =>
          !module.refs.length && !segments.some((s) => covers(module, s.label)),
      )
      .map((module) => module.name),
    unmatchedExclusions: exclusions
      .filter((item) => !segments.some((s) => leaves(item.module, s.label)))
      .map((item) => item.text),
  };
}
