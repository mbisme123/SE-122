export const version = "011-teacher-admission";

export const sql = `
ALTER TABLE public.users DROP CONSTRAINT users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check
  CHECK (role IN ('student', 'teacher', 'staff'));

ALTER TABLE public.thpt_students
  ADD COLUMN teacher_qualification text,
  ADD COLUMN teacher_subject text,
  ADD CONSTRAINT thpt_teacher_profile_complete CHECK (
    (teacher_qualification IS NULL AND teacher_subject IS NULL)
    OR (teacher_qualification IS NOT NULL AND teacher_subject IS NOT NULL
        AND length(btrim(teacher_qualification)) BETWEEN 1 AND 120
        AND length(btrim(teacher_subject)) BETWEEN 1 AND 120
        AND birth_year IS NOT NULL AND email_normalized IS NOT NULL)
  );

ALTER TABLE public.student_import_rows
  ADD COLUMN teacher_qualification text,
  ADD COLUMN teacher_subject text;

CREATE FUNCTION public.apply_provisioned_teacher_role()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.role = 'student' AND EXISTS (
    SELECT 1 FROM public.student_account_provisionings p
    JOIN public.thpt_students s ON s.id = p.student_id
    WHERE p.target_issuer = NEW.issuer AND p.keycloak_subject = NEW.subject
      AND p.status IN ('provisioning', 'retry_required', 'provisioned')
      AND s.status = 'active' AND s.teacher_qualification IS NOT NULL
  ) THEN
    NEW.role := 'teacher';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER users_provisioned_teacher_role_trg
  BEFORE INSERT ON public.users FOR EACH ROW
  EXECUTE FUNCTION public.apply_provisioned_teacher_role();
`;
