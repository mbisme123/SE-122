/**
 * Hides values that look like secrets before anything is stored or sent. It
 * knows common shapes only, which the page tells the user. Every pattern is
 * bounded, so the time grows in step with the text.
 */
export const MASK = "[ĐÃ CHE]";

const WHOLE: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,})/g,
  /\beyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,4000}/g,
];
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g;
const URL_PASSWORD =
  /\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@"']{0,200}:)[^\s/@"']{1,500}(?=@)/gi;

/** "Mật khẩu" as typed, decomposed, or without accents. */
const PASSWORD = `password|passwd|pwd|m(?:ật|${"ật".normalize("NFD")}|at)[ _-]?kh(?:ẩu|${"ẩu".normalize("NFD")}|au)`;
/** A backtick cannot be written inside a String.raw template. */
const TICK = "`";
const KEY = `(?:${PASSWORD}|secret|token|api[_-]?key)`;
const PASSWORD_KEY = new RegExp(PASSWORD, "iu");
/** "Mật khẩu mặc định: ..." puts a few words before the colon. */
const WORDS = String.raw`(?:[ \t]{1,4}\p{L}{1,20}){0,3}?`;

/** <password>value</password>, with or without CDATA. */
const ELEMENT = new RegExp(
  String.raw`(<([\w.:-]{0,60}?${KEY}[\w.:-]{0,40})(?![\w.:-])[^<>]{0,300}>\s{0,40}(?:<!\[CDATA\[)?)([^<]{1,600}?)(?=(?:\]\]>)?\s{0,40}</\2\s{0,5}>)`,
  "giu",
);
/** <add key="DbPassword" value="..."/> */
const NAME_VALUE = new RegExp(
  String.raw`((?:name|key|id)\s{0,5}=\s{0,5}["'][^"'<>]{0,60}?(${KEY})[^"'<>]{0,40}["']\s{1,40}value\s{0,5}=\s{0,5}["'])([^"'<>\s]{6,300})(?=["'])`,
  "giu",
);
/** A quoted value given to a name that says it is a secret. */
const ASSIGNED = new RegExp(
  String.raw`((${KEY})[\w-]{0,40}${WORDS}["'${TICK}]?(?:\s{0,20}:\s{0,20}[A-Za-z_][\w<>[\]|]{0,60})?\s{0,20}(?::=|=>|[:=])\s{0,20}["'${TICK}“‘])([^\s"'${TICK}\\“”‘’]{8,})(?=["'${TICK}”’])`,
  "giu",
);
/** SQL writes PASSWORD 'value' with no sign in between. */
const SQL_PASSWORD =
  /(\b(?:password|identified by)[ \t]{1,20}')([^'\s]{4,200})(?=')/gi;
/** YAML writes values without quotes. */
const YAML_VALUE = new RegExp(
  String.raw`^([ \t-]{0,40}[\w.-]{0,40}(${KEY})[\w.-]{0,40}[ \t]{0,20}:[ \t]{1,20})([^\s#"'{}[\]$&*|>]{8,})`,
  "gimu",
);
/** Without quotes elsewhere: one word that ends the statement. */
const BARE = new RegExp(
  String.raw`((${KEY})[\w.-]{0,40}${WORDS}[ \t]{0,20}[:=][ \t]{0,20})([^\s"'${TICK}<>;,&(){}[\]“”‘’]{8,200})(?=[ \t]{0,20}(?:$|\r|#|//|[;,&<]))`,
  "gimu",
);

/** "x-csrf-token" or "OPENAI_API_KEY" name something; they are not values. */
const NAME_ONLY = /^[A-Za-z]+(?:[-_.][A-Za-z]+)+$/;
const PLACEHOLDER = /^(?:\$\{.*\}|\{\{.*\}\}|%\w+%|\*+|x+)$/i;
/** user.password or req.body.pass2 is an expression. */
const DOTTED = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/;

/** ERR_TOKEN_401, ERR401 or auth.error.token_401 name an error. */
const ERROR_CODE =
  /^(?:[A-Z]{1,12}\d{1,5}|(?:[A-Z]+|\d+)(?:[_-](?:[A-Z]+|\d+))+|[a-z]+(?:\.[a-z]+(?:_[a-z0-9]+)*)+)$/;

/** One upper-case word, such as TOKENEXPIRED, that reads like an error name. */
const ERROR_WORD =
  /^(?=[A-Z]{6,40}$)(?:(?:INVALID|MISSING|UNKNOWN|EXPIRED|REVOKED)[A-Z]+|[A-Z]+(?:EXPIRED|INVALID|MISSING|REVOKED|MISMATCH|REQUIRED|DENIED|NOTFOUND|FAILED|ERROR))$/;
/** Only a line that says it names an error code lets such a word through. */
const ERROR_CONTEXT = /mã lỗi|error code/iu;

function harmless(key: string, value: string): boolean {
  if (PLACEHOLDER.test(value)) return true;
  if (!NAME_ONLY.test(value)) return false;
  // In a password field even joined words are the password, unless they
  // only name one, as "new-password" does.
  return PASSWORD_KEY.test(key) ? /pass|pwd|khau/i.test(value) : true;
}

/** Without quotes, a plain word is more often prose or code than a secret. */
function looksSecret(key: string, value: string): boolean {
  if (harmless(key, value)) return false;
  if (/\p{L}/u.test(value) && /[\d!@#$%^*+=~?|]/.test(value)) return true;
  return PASSWORD_KEY.test(key) && value.split(/[-_]/).length >= 3;
}

/**
 * Hides secrets in file and folder names. Names that differ stay different, so
 * hiding them merges no folder and no file.
 */
export function maskPaths(paths: readonly string[]): (path: string) => string {
  const names = new Map<string, string>();
  const taken = new Set(paths.flatMap((path) => path.split("/")));
  let number = 0;
  const maskName = (name: string) => {
    const known = names.get(name);
    if (known !== undefined) return known;
    const masked = maskSecrets(name).text;
    let result = name;
    if (masked !== name) {
      do result = masked.replaceAll(MASK, `[ĐÃ CHE ${++number}]`);
      while (taken.has(result));
      taken.add(result);
    }
    names.set(name, result);
    return result;
  };
  return (path) => path.split("/").map(maskName).join("/");
}

/** Replaces secret values, never names, and keeps the number of lines. */
export function maskSecrets(
  text: string,
  source: "text" | "code" | "yaml" = "text",
): { text: string; count: number } {
  let count = 0;
  const hide = (found: string) => {
    count++;
    return MASK + "\n".repeat(found.split("\n").length - 1);
  };
  let result = text;
  // Requirements quote error codes after "token:"; a password never does.
  const skip = (key: string, value: string, line: string) =>
    harmless(key, value) ||
    (source === "text" &&
      !PASSWORD_KEY.test(key) &&
      (ERROR_CODE.test(value) ||
        (ERROR_WORD.test(value) && ERROR_CONTEXT.test(line.normalize("NFC")))));
  for (const pattern of WHOLE) result = result.replace(pattern, hide);
  for (const pattern of [BEARER, URL_PASSWORD, SQL_PASSWORD])
    result = result.replace(pattern, (_found, prefix: string) => {
      count++;
      return prefix + MASK;
    });
  result = result.replace(
    ELEMENT,
    (found, prefix: string, key: string, value: string) => {
      const inner = value.trim();
      const least = PASSWORD_KEY.test(key) ? 4 : 8;
      if (inner.length < least || /\s/.test(inner) || harmless(key, inner))
        return found;
      count++;
      return prefix + value.replace(inner, () => MASK);
    },
  );
  const replace = (
    pattern: RegExp,
    keep: (key: string, value: string, line: string) => boolean,
  ) => {
    result = result.replace(
      pattern,
      (
        found,
        prefix: string,
        key: string,
        value: string,
        offset: number,
        whole: string,
      ) => {
        // The full stop after a sentence is not part of the value.
        const end = /\.+$/.exec(value)?.[0] ?? "";
        const inner = value.slice(0, value.length - end.length);
        const line = whole.slice(
          whole.lastIndexOf("\n", offset) + 1,
          offset + found.length,
        );
        if (keep(key, inner, line)) return found;
        count++;
        return prefix + MASK + end;
      },
    );
  };
  replace(NAME_VALUE, skip);
  replace(ASSIGNED, skip);
  if (source === "yaml") replace(YAML_VALUE, skip);
  replace(
    BARE,
    (key, value, line) =>
      skip(key, value, line) ||
      !looksSecret(key, value) ||
      (source === "code" && DOTTED.test(value)),
  );
  return { text: result, count };
}
