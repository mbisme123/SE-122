export const version = "013-roster-preview-revision";

export const sql = `
ALTER TABLE public.class_roster_imports
  ADD COLUMN homeroom_revision integer CHECK (homeroom_revision >= 1);
`;
