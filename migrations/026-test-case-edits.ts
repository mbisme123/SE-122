export const version = "026-test-case-edits";

/**
 * People can correct or remove a test case. A removed row stays, so the other
 * codes do not move; added_round and first_technique keep the numbering too.
 */
export const sql = `
ALTER TABLE public.testgen_runs
  ADD COLUMN case_round integer NOT NULL DEFAULT 0 CHECK (case_round >= 0);

ALTER TABLE public.testgen_cases
  ADD COLUMN added_round integer NOT NULL DEFAULT 0 CHECK (added_round >= 0),
  ADD COLUMN first_technique text CHECK (first_technique IN ('equivalence','boundary','decision_table','state_transition','use_case','error_guessing')),
  ADD COLUMN edited_at timestamptz,
  ADD COLUMN deleted_at timestamptz;
`;
