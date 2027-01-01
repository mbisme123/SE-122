/**
 * Checks the sums a model writes. Only numbers, + - * /, brackets, min and max
 * are read; nothing is ever executed.
 */
const NUMBER = /\d+(?:[.,]\d+)*/g;

type Literal = { value: number; decimals: number };

/** 100.000 is a hundred thousand; 8,4 and 8.4 are both eight point four. */
function literal(text: string): Literal | null {
  const grouped = /^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text);
  const plain = grouped ? text.replaceAll(".", "") : text;
  if (!/^\d+(?:[.,]\d+)?$/.test(plain)) return null;
  const value = Number(plain.replace(",", "."));
  return Number.isFinite(value)
    ? { value, decimals: plain.split(/[.,]/)[1]?.length ?? 0 }
    : null;
}

const literalsIn = (text: string): Literal[] =>
  (text.match(NUMBER) ?? []).flatMap((found) => literal(found) ?? []);

/** Numbers written in a text, in one form, in the order they appear. */
export const numbersIn = (text: string): string[] =>
  literalsIn(text).map((item) => String(item.value));

const MAX_TEXT = 2_000;
const MAX_DEPTH = 20;

class Unreadable extends Error {}

/** "8,4" can be a decimal; "102000,100000" and "8,4,10" cannot. */
const DECIMAL = /^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/;

/**
 * A min or max of one value means nothing, so where a call has no other
 * separator, the commas between its digits may be separators. Lists those
 * calls; "either" when the decimal reading is a number too.
 */
function loneCalls(text: string): { commas: number[]; either: boolean }[] {
  const numbers = [...text.matchAll(NUMBER)];
  const open: { call: boolean; separated: boolean; commas: number[] }[] = [];
  const found: { commas: number[]; either: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const here = open.at(-1);
    if (text[i] === "(")
      open.push({
        call: /(?:min|max)\s*$/.test(text.slice(Math.max(0, i - 8), i)),
        separated: false,
        commas: [],
      });
    else if (text[i] === ")") {
      const done = open.pop();
      if (done?.call && !done.separated && done.commas.length)
        found.push({
          commas: done.commas,
          either: done.commas.every((at) =>
            DECIMAL.test(
              numbers.find(
                (n) => n.index <= at && at < n.index + n[0].length,
              )![0],
            ),
          ),
        });
    } else if (here && text[i] === ";") here.separated = true;
    else if (here && text[i] === ",") {
      if (/\d/.test(text[i - 1] ?? "") && /\d/.test(text[i + 1] ?? ""))
        here.commas.push(i);
      else here.separated = true;
    }
  }
  return found;
}

function evaluate(source: string): number {
  const tokens = source.match(/min|max|\d+(?:[.,]\d+)*|\S/g) ?? [];
  let at = 0;
  const take = (expected?: string) => {
    const token = tokens[at++];
    if (token === undefined || (expected && token !== expected))
      throw new Unreadable();
    return token;
  };
  const factor = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Unreadable();
    const token = take();
    if (token === "-") return -factor(depth + 1);
    if (token === "(") {
      const value = sum(depth + 1);
      take(")");
      return value;
    }
    if (token === "min" || token === "max") {
      take("(");
      const values = [sum(depth + 1)];
      while (tokens[at] === "," || tokens[at] === ";") {
        at++;
        values.push(sum(depth + 1));
      }
      take(")");
      return Math[token](...values);
    }
    const number = literal(token);
    if (!number) throw new Unreadable();
    return number.value;
  };
  const product = (depth: number): number => {
    let value = factor(depth);
    while (tokens[at] === "*" || tokens[at] === "/")
      value = take() === "*" ? value * factor(depth) : value / factor(depth);
    return value;
  };
  const sum = (depth: number): number => {
    let value = product(depth);
    while (tokens[at] === "+" || tokens[at] === "-")
      value = take() === "+" ? value + product(depth) : value - product(depth);
    return value;
  };
  const value = sum(0);
  if (at !== tokens.length || !Number.isFinite(value)) throw new Unreadable();
  return value;
}

type Side = { value: number; written: Literal | null; worked: boolean };

/** What may follow a unit: a sign, punctuation or the end. */
const UNIT_END = new Set(["", ..."-+*/),;."]);

/** One side of an "=": a sum, a number, or words that only name the result. */
function side(text: string): Side | null {
  const math = text
    .replace(/[×·]/g, "*")
    .replace(/[−–]/g, "-")
    .replace(/÷/g, "/")
    .replace(/(?<=[\d)]\s*):(?=\s*[\d(])/g, "/")
    .replace(/^[^:]*:/, "")
    .replace(/(?<=[\d)\p{L}]\s)x(?=\s*[\d(])|(?<=[\d)])x(?=\s*[\d(])/giu, "*")
    // A unit after a number, such as "ngày" or "đ". The whole run of words is
    // taken in one pass: repeating word by word can take exponential time.
    .replace(/(?<=[\d)])[\p{L}\s]+/gu, (run, at: number, whole: string) =>
      UNIT_END.has(whole.charAt(at + run.length)) &&
      !run.split(/\s+/).some((word) => word === "min" || word === "max")
        ? ""
        : run,
    )
    .replace(/\.\s*$/, "")
    .trim();
  if (!/\d/.test(math)) return null;
  const worked = /[-+*/]|min|max/.test(math);
  if (/%/.test(math) || /\p{L}/u.test(math.replace(/min|max/g, ""))) {
    // Without an operator it is a label, such as "Điểm 15 phút".
    if (!worked && !/%/.test(math)) return null;
    throw new Unreadable();
  }
  const written = /^\d+(?:[.,]\d+)*$/.test(math) ? literal(math) : null;
  return { value: evaluate(math), written, worked };
}

/** Splits at a sign that is outside brackets. */
function split(text: string, signs: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (depth <= 0 && signs.includes(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts;
}

export type Calculation =
  | { status: "ok"; values: number[] }
  | { status: "wrong"; written: number; correct: number }
  | { status: "unknown" };

const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** Calls that read either way; each one doubles the readings tried. */
const MAX_EITHER = 4;

export function checkCalculation(text: string): Calculation {
  if (text.length > MAX_TEXT) return { status: "unknown" };
  const calls = loneCalls(text);
  const either = calls.filter((call) => call.either);
  if (either.length > MAX_EITHER) return { status: "unknown" };
  // Bit n of "decimals" keeps the commas of the nth unclear call as written.
  const readings = Array.from({ length: 1 << either.length }, (_, decimals) => {
    const out = text.split("");
    for (const call of calls) {
      const n = either.indexOf(call);
      if (n < 0 || !(decimals & (1 << n)))
        for (const at of call.commas) out[at] = ";";
    }
    return readCalculation(out.join(""));
  });
  const first = readings[0]!;
  // "min(8,4)" may be 4 or 8,4: where that decides the verdict, or the right
  // answer of a wrong sum, the sum is not checked.
  const verdict = (reading: Calculation) =>
    reading.status === "wrong"
      ? `${reading.written} ${reading.correct}`
      : reading.status;
  return readings.every((reading) => verdict(reading) === verdict(first))
    ? first
    : { status: "unknown" };
}

function readCalculation(text: string): Calculation {
  const values: number[] = [];
  let compared = false;
  try {
    for (const statement of split(text, ";\n")) {
      if (!statement.trim()) continue;
      const rounded = statement.includes("≈");
      let previous: Side | null = null;
      let worked = false;
      let pairs = 0;
      for (const part of split(statement, "=≈")) {
        const next = side(part);
        if (!next) continue;
        worked ||= next.worked;
        values.push(next.value);
        if (previous) {
          const result: Literal | null = next.written ?? previous.written;
          const slack =
            result && (result.decimals || rounded)
              ? 0.5 * 10 ** -result.decimals
              : 0;
          if (Math.abs(previous.value - next.value) > slack + 1e-9) {
            const [written, worth] = next.written
              ? [next.value, previous.value]
              : [previous.value, next.value];
            return {
              status: "wrong",
              written: round(written),
              correct: round(worth),
            };
          }
          pairs++;
        }
        previous = next;
      }
      if (!pairs || !worked) return { status: "unknown" };
      compared = true;
    }
  } catch (error) {
    if (error instanceof Unreadable) return { status: "unknown" };
    throw error;
  }
  return compared ? { status: "ok", values } : { status: "unknown" };
}

const vietnamese = (value: number) => String(value).replace(".", ",");
const CHECK = "Cần kiểm tra lại số:";

/**
 * A warning for a case whose expected result holds a number that had to be
 * worked out: a decimal, or 10 and more, that appears nowhere in its inputs.
 */
export function calculationWarning(input: {
  expected: string;
  calculation: string;
  inputs: string;
}): string {
  const known = new Set(numbersIn(input.inputs));
  const derived = literalsIn(input.expected).filter(
    (item) =>
      (item.decimals || item.value >= 10) && !known.has(String(item.value)),
  );
  if (!input.calculation.trim())
    return derived.length
      ? `${CHECK} kết quả mong đợi có số không thấy trong dữ liệu và không kèm phép tính.`
      : "";
  const checked = checkCalculation(input.calculation);
  if (checked.status === "wrong")
    return `${CHECK} phép tính ghi ${vietnamese(checked.written)}, đúng là ${vietnamese(checked.correct)}.`;
  if (checked.status === "unknown")
    return `${CHECK} hệ thống không kiểm được phép tính.`;
  const found = (item: Literal) =>
    checked.values.some(
      (value) => Math.abs(value - item.value) <= 0.5 * 10 ** -item.decimals,
    );
  const decimals = derived.filter((item) => item.decimals);
  const off = decimals.length
    ? !decimals.every(found)
    : derived.length > 0 && !derived.some(found);
  return off ? `${CHECK} kết quả mong đợi không khớp phép tính.` : "";
}
