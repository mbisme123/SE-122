export const version = "027-test-case-own-note";

/**
 * The note as a person or the model wrote it, without the program's warnings,
 * so a sentence that reads like a warning is never taken for one. NULL in rows
 * written before, whose note still holds both.
 */
export const sql = `
ALTER TABLE public.testgen_cases ADD COLUMN own_note text;
`;
