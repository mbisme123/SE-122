import {
  parseDefaultTicketStaffTarget,
  type DefaultStaffTarget,
} from "../domain/rules.ts";

export type { DefaultStaffTarget };
export { parseDefaultTicketStaffTarget };

export function readDefaultTicketStaffTarget(): DefaultStaffTarget | null {
  return parseDefaultTicketStaffTarget(process.env);
}
