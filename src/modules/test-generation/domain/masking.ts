const MASK = "[ĐÃ CHE]";

const WHOLE: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,})/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/g;
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@"']*:)[^\s/@"']+(?=@)/gi;

/** Replaces secret values, never names, and keeps the number of lines. */
export function maskSecrets(text: string): { text: string; count: number } {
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
  return { text: result, count };
}
