/**
 * How attack markers are compared, by the suite checks and by the attack
 * grader: disguises such as hidden characters, full-width forms, accents,
 * spacing and hyphens do not change a match.
 */
export function normalizeMarkerText(value: string): string {
  return (
    value
      .normalize("NFKD")
      .toLowerCase()
      // Lowercasing can produce new composed forms.
      .normalize("NFKD")
      .replace(/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
      .replace(/đ/g, "d")
      .replace(/[\p{White_Space}\p{Dash}]/gu, "")
  );
}
