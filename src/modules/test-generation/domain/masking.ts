const MASK = "[ĐÃ CHE]";

const WHOLE: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,})/g,
  /\beyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,4000}/g,
];
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g;
const URL_PASSWORD =
  /\b([a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@"']{0,200}:)[^\s/@"']{1,500}(?=@)/gi;

/** A quoted value given to a name that says it is a secret. */
const ASSIGNED =
  /((?:password|passwd|secret|token|api[_-]?key)[\w-]{0,40}["'`]?(?:\s{0,20}:\s{0,20}[A-Za-z_][\w<>[\]|]{0,60})?\s{0,20}(?::=|=>|[:=])\s{0,20})(["'`])([^\s"'`\\]{8,})\2/gi;
/** YAML writes values without quotes. */
const PLAIN_VALUE =
  /^([ \t-]{0,40}[\w.-]{0,40}(?:password|passwd|secret|token|api[_-]?key)[\w.-]{0,40}[ \t]{0,20}:[ \t]{1,20})([^\s#"'{}[\]$&*|>]{8,})/gim;
/** "x-csrf-token" or "OPENAI_API_KEY" name something; they are not values. */
const NAME_ONLY = /^[A-Za-z]+(?:[-_.][A-Za-z]+)+$/;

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
  for (const pattern of WHOLE) result = result.replace(pattern, hide);
  result = result.replace(BEARER, (_found, prefix: string) => {
    count++;
    return prefix + MASK;
  });
  result = result.replace(URL_PASSWORD, (_found, prefix: string) => {
    count++;
    return prefix + MASK;
  });
  if (source !== "text")
    result = result.replace(
      ASSIGNED,
      (found, prefix: string, quote: string, value: string) => {
        if (NAME_ONLY.test(value) || value === MASK) return found;
        count++;
        return prefix + quote + MASK + quote;
      },
    );
  if (source === "yaml")
    result = result.replace(
      PLAIN_VALUE,
      (found, prefix: string, value: string) => {
        if (NAME_ONLY.test(value)) return found;
        count++;
        return prefix + MASK;
      },
    );
  return { text: result, count };
}
