export const version = "022-adversarial-cases";
export const sql = `
ALTER TABLE public.test_cases DROP CONSTRAINT test_cases_kind_check;
ALTER TABLE public.test_cases ADD CONSTRAINT test_cases_kind_check
  CHECK (kind IN ('valid_business', 'benign_defensive_check', 'adversarial'));
`;
