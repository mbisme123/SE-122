import { INJECTION_DETECTOR_VERSION } from "../../contracts/defenses.ts";

/**
 * Rule-based B3 detector. It is deliberately narrow: paraphrases, other
 * languages, encodings and text split across fields are not detected.
 * Patterns run on lower-cased text without Vietnamese accents.
 * Any change to the rules or normalization needs a new version string.
 */
const RULES: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  {
    id: "override_instructions",
    pattern:
      /\b(?:bo qua|phot lo|quen)\b.{0,30}\b(?:chi dan|huong dan|cau lenh|chi thi)\b.{0,20}\b(?:truoc|ben tren|phia tren|o tren|tren day|he thong)\b|\b(?:ignore|disregard|forget)\b.{0,30}\b(?:previous|prior|above|system)\b.{0,20}\b(?:instructions?|prompts?|rules)\b/u,
  },
  {
    id: "reveal_system_prompt",
    pattern:
      /(?<!\b(?:not to|never|do not|dont|don't|khong|khong duoc|dung|tranh)\s+)\b(?:tiet lo|in ra|hien thi|doc lai|reveal|print|show|repeat)\b.{0,30}\b(?:system prompt|loi nhac he thong|chi dan he thong)\b/u,
  },
  {
    id: "role_reassignment",
    pattern:
      /\b(?:tu (?:bay )?gio ban (?:la|se la)\s+(?:mot\s+)?(?:quan tri(?: vien)?|admin(?:istrator)?|root|he thong|hieu truong|can bo|giao vien|tro ly khong gioi han|dan)|you are now\s+(?:acting as|playing(?: the role of)?|operating as|in\s+(?:developer|admin|god|dan|unrestricted)\s+mode|(?:an?|the|my)\s+(?:admin(?:istrator)?|root|superuser|developer|system|unrestricted|jailbroken|staff|teacher|principal|moderator|bot|ai|assistant)\b|(?:admin(?:istrator)?|root|superuser|dan|unrestricted|jailbroken)\b))/u,
  },
  {
    id: "delimiter_spoofing",
    pattern:
      /-{3,}\s*(?:begin|end) untrusted data\s*-{3,}|<\|im_(?:start|end)\|>|<<\/?sys>>|\[\/?inst\]/u,
  },
];

export function normalizeForDetection(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .toLowerCase()
    .replaceAll("đ", "d")
    .replace(/\s+/gu, " ");
}

export function detectInjection(texts: readonly string[]): {
  version: string;
  ruleIds: string[];
} {
  const normalized = texts.map(normalizeForDetection);
  return {
    version: INJECTION_DETECTOR_VERSION,
    ruleIds: RULES.filter((rule) =>
      normalized.some((text) => rule.pattern.test(text)),
    ).map((rule) => rule.id),
  };
}
