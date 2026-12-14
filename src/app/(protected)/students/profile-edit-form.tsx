"use client";

import { useRef, useState, type FormEvent } from "react";
import type {
  StudentGender,
  StudentProvisioningStatus,
  StudentRecordDto,
} from "../../../contracts/students.ts";

type Props = {
  csrf: string;
  record: StudentRecordDto;
  onSaved: (updated: StudentRecordDto) => Promise<void> | void;
  onCancel: () => void;
};

const PROVISIONING_LABELS: Record<StudentProvisioningStatus, string> = {
  not_provisioned: "Chưa cấp tài khoản",
  provisioning: "Đang cấp tài khoản",
  provisioned: "Đã liên kết tài khoản",
  retry_required: "Cần đối soát / thử lại",
};

const GENDER_OPTIONS: Array<{ value: StudentGender; label: string }> = [
  { value: "nam", label: "Nam" },
  { value: "nu", label: "Nữ" },
  { value: "khac", label: "Khác" },
  { value: "khong_cung_cap", label: "Không cung cấp" },
];

const FIELD_LABELS = {
  fullName: "Họ và tên",
  birthYear: "Năm sinh",
  gender: "Giới tính",
  email: "Email",
  qualification: "Bằng cấp",
  subject: "Môn học",
};
type ProfileField = keyof typeof FIELD_LABELS;
const PROFILE_FIELDS = Object.keys(FIELD_LABELS) as ProfileField[];

function profileValues(record: StudentRecordDto): Record<ProfileField, string> {
  return {
    fullName: record.fullName,
    birthYear: record.birthYear === null ? "" : String(record.birthYear),
    gender: record.gender ?? "",
    email: record.email ?? "",
    qualification: record.teacher?.qualification ?? "",
    subject: record.teacher?.subject ?? "",
  };
}

export default function ProfileEditForm({
  csrf,
  record,
  onSaved,
  onCancel,
}: Props) {
  const [baseline, setBaseline] = useState<StudentRecordDto>(record);
  const [draft, setDraft] = useState<Partial<Record<ProfileField, string>>>({});
  const [overlappingFields, setOverlappingFields] = useState<ProfileField[]>(
    [],
  );

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflictRecord, setConflictRecord] = useState<StudentRecordDto | null>(
    null,
  );

  const isTeacher = Boolean(baseline.teacher);
  const emailEditable = baseline.emailEditable !== false;
  const original = profileValues(baseline);
  const { fullName, birthYear, gender, email, qualification, subject } = {
    ...original,
    ...draft,
  };
  const changedFields = PROFILE_FIELDS.filter((field) => {
    const value = draft[field];
    return (
      value !== undefined &&
      value.trim() !== original[field] &&
      (field !== "email" || emailEditable)
    );
  });

  function updateField(field: ProfileField, value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }));
  }

  function handleReloadLatest() {
    if (busyRef.current || !conflictRecord) return;
    const latest = profileValues(conflictRecord);
    const retained: Partial<Record<ProfileField, string>> = {};
    for (const field of changedFields) {
      if (field !== "email" || conflictRecord.emailEditable !== false) {
        retained[field] = draft[field];
      }
    }
    setOverlappingFields(
      changedFields.filter(
        (field) =>
          retained[field] !== undefined &&
          latest[field] !== original[field] &&
          retained[field]?.trim() !== latest[field],
      ),
    );
    setDraft(retained);
    setBaseline(conflictRecord);
    setConflictRecord(null);
    setFieldErrors({});
    setError(
      "Đã tải dữ liệu máy chủ. Bản nháp giữ các trường bạn đã chỉnh sửa.",
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current) return;
    setError("");
    setFieldErrors({});
    setConflictRecord(null);

    const patch: Record<string, unknown> = {
      expectedRevision: baseline.revision,
    };

    for (const field of changedFields) patch[field] = draft[field];

    if (Object.keys(patch).length <= 1) {
      setError("Chưa có thay đổi nào so với dữ liệu hiện tại.");
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch(`/api/students/${baseline.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify(patch),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 409 && payload?.error?.code === "CONFLICT") {
        const latest = payload?.error?.details?.serverRecord as
          StudentRecordDto | undefined;
        setConflictRecord(latest ?? null);
        setError(
          payload?.error?.message ??
            "Hồ sơ vừa được chỉnh sửa ở phiên khác. Vui lòng tải dữ liệu mới để đối chiếu.",
        );
        return;
      }
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể lưu thay đổi hồ sơ.");
        if (payload?.error?.fieldErrors) {
          setFieldErrors(payload.error.fieldErrors);
        }
        return;
      }

      const updated = payload.data as StudentRecordDto;
      await onSaved(updated);
    } catch {
      setError("Không thể kết nối khi lưu thay đổi hồ sơ.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      className="panel border-2 border-blue-700 space-y-4"
      aria-labelledby="profile-edit-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-2">
        <h3 id="profile-edit-heading" className="font-semibold">
          {isTeacher ? "Sửa hồ sơ giáo viên" : "Sửa hồ sơ học sinh"}:{" "}
          <span className="font-mono">{baseline.studentCode}</span>
        </h3>
        <button
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={onCancel}
        >
          Đóng
        </button>
      </div>

      {/* Locked read-only context */}
      <div className="rounded border border-gray-200 bg-gray-50 p-3 text-xs text-gray-800 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <span className="font-medium">Mã hồ sơ (khóa):</span>{" "}
          <span className="font-mono">{baseline.studentCode}</span>
        </div>
        <div>
          <span className="font-medium">Loại hồ sơ (khóa):</span>{" "}
          {isTeacher ? "Giáo viên" : "Học sinh"}
        </div>
        <div>
          <span className="font-medium">Lớp / Khối / Năm học (khóa):</span>{" "}
          {baseline.className} · Khối {baseline.gradeLevel} ·{" "}
          {baseline.schoolYear}
        </div>
        <div>
          <span className="font-medium">Ảnh & Tài khoản:</span>{" "}
          {baseline.avatarLocked ? "Ảnh đã khóa" : "Chưa khóa ảnh"} ·{" "}
          {PROVISIONING_LABELS[baseline.accountProvisioningStatus]} (rev{" "}
          {baseline.revision})
        </div>
      </div>

      {error ? (
        <div
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900 space-y-2"
          role="alert"
        >
          <p>{error}</p>
          {conflictRecord ? (
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={handleReloadLatest}
            >
              Tải dữ liệu mới
            </button>
          ) : null}
        </div>
      ) : null}
      {overlappingFields.length > 0 ? (
        <div
          role="status"
          className="rounded border border-amber-300 p-3 text-sm"
        >
          <p>
            Các trường sau cũng đã được người khác sửa. Đối chiếu giá trị máy
            chủ trước khi lưu.
          </p>
          <ul className="list-disc pl-5">
            {overlappingFields.map((field) => (
              <li key={field}>
                {FIELD_LABELS[field]} —{" "}
                {field === "gender"
                  ? (GENDER_OPTIONS.find(
                      (option) => option.value === original[field],
                    )?.label ?? "Chưa có")
                  : original[field] || "Chưa có"}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block">
            <span className="block text-sm font-medium">Họ và tên</span>
            <input
              aria-label="Họ và tên cần sửa"
              type="text"
              required
              maxLength={200}
              value={fullName}
              onChange={(e) => updateField("fullName", e.target.value)}
              disabled={busy}
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
            />
            {baseline.fullName !== fullName.trim() ? (
              <span className="block text-xs text-gray-600">
                Hiện tại trên máy chủ: {baseline.fullName}
              </span>
            ) : null}
            {fieldErrors.full_name ? (
              <span className="text-sm text-red-700">
                {fieldErrors.full_name}
              </span>
            ) : null}
          </label>

          <label className="block">
            <span className="block text-sm font-medium">
              Email {emailEditable ? "" : "(Chỉ đọc)"}
            </span>
            <input
              aria-label="Email cần sửa"
              type="email"
              maxLength={254}
              value={email}
              onChange={(e) => updateField("email", e.target.value)}
              disabled={busy || !emailEditable}
              readOnly={!emailEditable}
              className={`mt-1 w-full rounded border px-3 py-2 ${
                emailEditable
                  ? "border-gray-300 bg-white"
                  : "border-gray-200 bg-gray-100 text-gray-600"
              }`}
            />
            {!emailEditable ? (
              <span className="block text-xs text-amber-800">
                {baseline.emailLockedReason ??
                  "Email bị khóa sau khi đã bắt đầu cấp tài khoản."}
              </span>
            ) : null}
            {fieldErrors.email ? (
              <span className="text-sm text-red-700">{fieldErrors.email}</span>
            ) : null}
          </label>

          <label className="block">
            <span className="block text-sm font-medium">Năm sinh</span>
            <input
              aria-label="Năm sinh cần sửa"
              type="number"
              min={1900}
              max={2030}
              value={birthYear}
              onChange={(e) => updateField("birthYear", e.target.value)}
              disabled={busy}
              placeholder="Ví dụ: 2010"
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
            />
            {fieldErrors.birth_year ? (
              <span className="text-sm text-red-700">
                {fieldErrors.birth_year}
              </span>
            ) : null}
          </label>

          <label className="block">
            <span className="block text-sm font-medium">Giới tính</span>
            <select
              aria-label="Giới tính cần sửa"
              value={gender}
              onChange={(e) => updateField("gender", e.target.value)}
              disabled={busy}
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
            >
              <option value="">-- Chưa cập nhật --</option>
              {GENDER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            {fieldErrors.gender ? (
              <span className="text-sm text-red-700">{fieldErrors.gender}</span>
            ) : null}
          </label>

          {isTeacher ? (
            <>
              <label className="block">
                <span className="block text-sm font-medium">Bằng cấp</span>
                <input
                  aria-label="Bằng cấp cần sửa"
                  type="text"
                  required
                  maxLength={120}
                  value={qualification}
                  onChange={(e) => updateField("qualification", e.target.value)}
                  disabled={busy}
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                />
                {fieldErrors.qualification ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.qualification}
                  </span>
                ) : null}
              </label>

              <label className="block">
                <span className="block text-sm font-medium">Môn học</span>
                <input
                  aria-label="Môn học cần sửa"
                  type="text"
                  required
                  maxLength={120}
                  value={subject}
                  onChange={(e) => updateField("subject", e.target.value)}
                  disabled={busy}
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                />
                {fieldErrors.subject ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.subject}
                  </span>
                ) : null}
              </label>
            </>
          ) : null}
        </div>

        <div className="action-group">
          <button type="submit" className="primary-button" disabled={busy}>
            {busy ? "Đang lưu…" : "Lưu thay đổi"}
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={onCancel}
          >
            Hủy
          </button>
        </div>
      </form>
    </section>
  );
}
