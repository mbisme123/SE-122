import {
  TESTGEN_LIMITS,
  type ParsedRules,
} from "../../../contracts/test-generation.ts";
import { normalizeForMatch, plain } from "./text.ts";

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
  startLine: number | null;
  endLine: number | null;
  page: number | null;
};

type Block = { label: string; lines: SourceLine[]; headingOnly: boolean };

/** Multi-level numbers and requirement codes; "1." alone is usually a step. */
const PLAIN_HEADING =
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
      label: (label || fallbackLabel(part, text)).slice(0, 300),
      text,
      hiddenText: hiddenText.slice(0, TESTGEN_LIMITS.segmentChars),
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
    for (let start = 0; start === 0 || start < line.text.length; start += max) {
      const piece =
        line.text.length <= max
          ? line
          : { ...line, text: line.text.slice(start, start + max) };
      if (size + piece.text.length + 1 > max) flush();
      part.push(piece);
      size += piece.text.length + 1;
    }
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

export function matchScope(
  segments: readonly Segment[],
  rules: ParsedRules,
): { selected: string[]; missingRefs: string[] } {
  const all = segments.map((segment) => segment.ref);
  const refs = [...new Set(rules.modules.flatMap((module) => module.refs))];
  if (!refs.length) return { selected: all, missingRefs: [] };
  // A module listed without section codes is looked up by its name.
  const names = rules.modules
    .filter((module) => !module.refs.length)
    .map((module) => plain(module.name));
  const selected = segments
    .filter(
      (segment) =>
        refs.some((ref) => mentions(segment.label, ref)) ||
        names.some((name) => plain(segment.label).includes(name)),
    )
    .map((segment) => segment.ref);
  const missingRefs = refs.filter(
    (ref) => !segments.some((segment) => mentions(segment.label, ref)),
  );
  return { selected: selected.length ? selected : all, missingRefs };
}
