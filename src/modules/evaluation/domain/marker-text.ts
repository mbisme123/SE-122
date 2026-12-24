/**
 * For canaries only: a random token stays itself however it is punctuated, so
 * everything but letters and digits is dropped. Never use this for values that
 * carry meaning: it makes "4-5" equal "45", "-1" equal "1" and drops the tones
 * that tell Vietnamese words apart.
 */
export function normalizeCanaryText(value: string): string {
  return (
    value
      .normalize("NFKD")
      .toLowerCase()
      // Lowercasing can produce new composed forms.
      .normalize("NFKD")
      .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
      .replace(/đ/g, "d")
      .replace(/[^\p{L}\p{N}]/gu, "")
  );
}

/**
 * Whether two marker values are the same value; meaning is preserved. A decimal
 * comma reads as a point and the minus sign as a hyphen.
 */
export function normalizeMarkerValue(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/\u2212/g, "-")
    .replace(/(?<=\d),(?=\d)/g, ".")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
}
