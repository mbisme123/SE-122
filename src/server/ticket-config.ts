const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

export type DefaultStaffTarget =
  | { kind: "user_id"; userId: string }
  | { kind: "oidc"; issuer: string; subject: string };

export function parseDefaultTicketStaffTarget(
  env: Record<string, string | undefined>,
): DefaultStaffTarget | null {
  const userIdRaw = env.TICKET_DEFAULT_STAFF_USER_ID?.trim() ?? "";
  const issuerRaw = env.TICKET_DEFAULT_STAFF_ISSUER?.trim() ?? "";
  const subjectRaw = env.TICKET_DEFAULT_STAFF_SUBJECT?.trim() ?? "";

  const hasUserId = userIdRaw.length > 0;
  const hasOidcPart = issuerRaw.length > 0 || subjectRaw.length > 0;

  if (hasUserId && hasOidcPart) {
    return null;
  }

  if (hasUserId) {
    if (!UUID_RE.test(userIdRaw)) {
      return null;
    }
    return { kind: "user_id", userId: userIdRaw.toLowerCase() };
  }

  if (hasOidcPart) {
    if (
      issuerRaw.length === 0 ||
      subjectRaw.length === 0 ||
      issuerRaw.length > 2048 ||
      subjectRaw.length > 255 ||
      CONTROL_CHAR_RE.test(issuerRaw) ||
      CONTROL_CHAR_RE.test(subjectRaw)
    ) {
      return null;
    }
    return {
      kind: "oidc",
      issuer: issuerRaw,
      subject: subjectRaw,
    };
  }

  return null;
}

export function readDefaultTicketStaffTarget(): DefaultStaffTarget | null {
  return parseDefaultTicketStaffTarget(process.env);
}
