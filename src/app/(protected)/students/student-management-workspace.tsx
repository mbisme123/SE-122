"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  MAX_AVATAR_BYTES,
  MAX_ZIP_BYTES,
  type ArchiveStudentProfileResultDto,
  type BatchProvisionAccountsResultDto,
  type KeycloakDeactivationRetryResultDto,
  type KeycloakLockStatus,
  type StudentClassOption,
  type StudentImportBatchDto,
  type StudentProvisioningStatus,
  type StudentRecordDto,
} from "../../../contracts/students.ts";
import ProfileEditForm from "./profile-edit-form.tsx";
import RosterWorkspace from "./roster-workspace.tsx";

type Props = {
  csrf: string;
  initialStudents: StudentRecordDto[];
  classes: StudentClassOption[];
};

const PROVISIONING_LABELS: Record<StudentProvisioningStatus, string> = {
  not_provisioned: "Chưa cấp",
  provisioning: "Đang xử lý",
  provisioned: "Đã cấp",
  retry_required: "Cần thử lại",
};

const GENDER_LABELS: Record<string, string> = {
  nam: "Nam",
  nu: "Nữ",
  khac: "Khác",
  khong_cung_cap: "Không cung cấp",
};

const KEYCLOAK_LOCK_LABELS: Record<KeycloakLockStatus, string> = {
  not_applicable: "Chưa cấp tài khoản",
  pending: "Chờ khóa Keycloak",
  processing: "Chờ khóa Keycloak",
  locked: "Đã khóa",
  retry_required: "Chờ khóa Keycloak",
  failed: "Cần xử lý",
};

function normalizeProfileSearch(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("vi")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("đ", "d");
}

export default function StudentManagementWorkspace({
  csrf,
  initialStudents,
  classes,
}: Props) {
  const [mode, setMode] = useState<"single" | "zip" | "roster">("single");
  const [teacher, setTeacher] = useState(false);
  const [showTeachers, setShowTeachers] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"active" | "archived">(
    "active",
  );
  const [students, setStudents] = useState<StudentRecordDto[]>(initialStudents);
  const [profileQuery, setProfileQuery] = useState("");
  const statusRef = useRef<"active" | "archived">("active");
  const listRequest = useRef<AbortController | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState("");
  const searchText = normalizeProfileSearch(profileQuery);
  const visibleProfiles = (listLoading || listError ? [] : students).filter(
    (profile) =>
      profile.status === statusFilter &&
      Boolean(profile.teacher) === showTeachers &&
      (!searchText ||
        [
          profile.studentCode,
          profile.fullName,
          profile.email ?? "",
          profile.className,
        ].some((value) => normalizeProfileSearch(value).includes(searchText))),
  );
  const [editingRecord, setEditingRecord] = useState<StudentRecordDto | null>(
    null,
  );
  const [archivingTarget, setArchivingTarget] =
    useState<StudentRecordDto | null>(null);
  const [archiveReason, setArchiveReason] = useState("");
  const [homeroomBlockClasses, setHomeroomBlockClasses] = useState<Array<{
    classId: string;
    classCode: string;
    schoolYear: string;
  }> | null>(null);
  const [rosterInitialClassId, setRosterInitialClassId] = useState<
    string | null
  >(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Single admission state
  const defaultClass = classes[0] ?? {
    classCode: "10A1",
    schoolYear: "2026-2027",
    gradeLevel: 10 as const,
  };
  const [selectedClassKey, setSelectedClassKey] = useState(
    `${defaultClass.schoolYear}::${defaultClass.classCode}`,
  );
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [avatarConfirmed, setAvatarConfirmed] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // ZIP import state
  const [importBatch, setImportBatch] = useState<StudentImportBatchDto | null>(
    null,
  );
  const [batchProvisionResult, setBatchProvisionResult] =
    useState<BatchProvisionAccountsResultDto | null>(null);
  const [confirmingProvisionTarget, setConfirmingProvisionTarget] = useState<
    | { kind: "single"; studentId: string; studentCode: string; email: string }
    | { kind: "batch"; studentIds: string[] }
    | null
  >(null);

  useEffect(() => {
    return () => {
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    };
  }, [previewObjectUrl]);

  useEffect(() => () => listRequest.current?.abort(), []);

  async function refreshStudents() {
    const targetStatus = statusRef.current;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setListLoading(true);
    setListError("");
    try {
      const response = await fetch(`/api/students?status=${targetStatus}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setListError(
          payload?.error?.message ?? "Không thể tải danh sách hồ sơ.",
        );
        return;
      }
      setStudents([...payload.data.students, ...payload.data.teachers]);
    } catch {
      if (!controller.signal.aborted)
        setListError("Không thể tải danh sách hồ sơ.");
    } finally {
      if (listRequest.current === controller && !controller.signal.aborted) {
        listRequest.current = null;
        setListLoading(false);
      }
    }
  }

  async function handleStatusFilterChange(nextStatus: "active" | "archived") {
    statusRef.current = nextStatus;
    setStatusFilter(nextStatus);
    setEditingRecord(null);
    setArchivingTarget(null);
    setHomeroomBlockClasses(null);
    await refreshStudents();
  }

  async function executeArchiveProfile() {
    if (!archivingTarget || busyRef.current) return;
    const trimmedReason = archiveReason.trim();
    if (!trimmedReason) {
      setError("Vui lòng nhập lý do lưu trữ hồ sơ.");
      return;
    }
    setError("");
    setMessage("");
    setHomeroomBlockClasses(null);
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/students/${archivingTarget.id}/archive`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            expectedRevision: archivingTarget.revision,
            reason: trimmedReason,
          }),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (
        response.status === 409 &&
        payload?.error?.code === "TEACHER_HAS_HOMEROOM"
      ) {
        setHomeroomBlockClasses(payload?.error?.details?.classes ?? []);
        setError(
          payload?.error?.message ??
            "Giáo viên vẫn đang được phân công chủ nhiệm lớp.",
        );
        return;
      }
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể lưu trữ hồ sơ.");
        return;
      }
      const result = payload.data as ArchiveStudentProfileResultDto;
      const lockText = KEYCLOAK_LOCK_LABELS[result.keycloakLockStatus];
      setArchivingTarget(null);
      setArchiveReason("");
      setEditingRecord(null);
      setMessage(
        `Đã lưu trữ hồ sơ ${result.student.studentCode} (${result.student.fullName}). Trạng thái tài khoản: ${lockText}.${result.releasedClassCode ? ` Đã giải phóng 1 chỗ lớp ${result.releasedClassCode}.` : ""}`,
      );
      await refreshStudents();
    } catch {
      setError("Không thể kết nối khi lưu trữ hồ sơ.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleRetryKeycloakLock(student: StudentRecordDto) {
    if (busyRef.current) return;
    setError("");
    setMessage("");
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/students/${student.id}/archive/keycloak-retries`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify(
            student.keycloakLockJobId
              ? { jobId: student.keycloakLockJobId }
              : {},
          ),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          payload?.error?.message ??
            "Chưa thể khóa tài khoản Keycloak lúc này.",
        );
        return;
      }
      const result = payload.data as KeycloakDeactivationRetryResultDto;
      setMessage(
        `Trạng thái khóa Keycloak cho ${result.student.studentCode}: ${KEYCLOAK_LOCK_LABELS[result.keycloakLockStatus]}.`,
      );
      await refreshStudents();
    } catch {
      setError("Không thể kết nối để thử khóa lại Keycloak.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function handleAvatarChange(file: File | undefined) {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      setPreviewObjectUrl(null);
    }
    setAvatarConfirmed(false);
    if (!file) return;
    if (file.size > MAX_AVATAR_BYTES) {
      setError("Ảnh đại diện vượt quá giới hạn 2 MiB.");
      return;
    }
    setError("");
    setPreviewObjectUrl(URL.createObjectURL(file));
  }

  async function handleSingleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current) return;
    setError("");
    setMessage("");
    setFieldErrors({});

    if (!avatarConfirmed) {
      setError(
        "Vui lòng kiểm tra ảnh xem trước và đánh dấu xác nhận trước khi lưu.",
      );
      return;
    }

    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const [schoolYear, classCode] = selectedClassKey.split("::");
    form.delete("classPair");
    form.set("schoolYear", schoolYear ?? "");
    form.set("classCode", classCode ?? "");

    const avatarFile = form.get("avatar");
    if (!(avatarFile instanceof File) || avatarFile.size === 0) {
      setError("Vui lòng chọn ảnh đại diện JPEG hoặc PNG.");
      return;
    }
    if (avatarFile.size > MAX_AVATAR_BYTES) {
      setError("Ảnh đại diện vượt quá giới hạn 2 MiB.");
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/students", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: form,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể lưu hồ sơ.");
        if (payload?.error?.fieldErrors) {
          setFieldErrors(payload.error.fieldErrors);
        }
        return;
      }
      const created = payload.data as StudentRecordDto;
      setShowTeachers(Boolean(created.teacher));
      setMessage(
        `Đã lưu hồ sơ ${created.studentCode} (${created.fullName}) và khóa ảnh đại diện.`,
      );
      formElement.reset();
      if (avatarInputRef.current) avatarInputRef.current.value = "";
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
        setPreviewObjectUrl(null);
      }
      setAvatarConfirmed(false);
      await refreshStudents();
    } catch {
      setError("Không thể kết nối tới máy chủ khi lưu hồ sơ.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleZipPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current) return;
    setError("");
    setMessage("");
    setFieldErrors({});
    setBatchProvisionResult(null);

    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Vui lòng chọn tệp ZIP chứa students.csv và thư mục avatars/.");
      return;
    }
    if (file.size > MAX_ZIP_BYTES) {
      setError("Tệp ZIP vượt quá giới hạn 25 MiB.");
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch("/api/student-imports", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: form,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể đọc tệp ZIP.");
        return;
      }
      const batch = payload.data as StudentImportBatchDto;
      setImportBatch(batch);
      setMessage(
        `Đã phân tích ${batch.totalRows} dòng: ${batch.validRows} hợp lệ, ${batch.invalidRows} có lỗi.`,
      );
    } catch {
      setError("Không thể kết nối khi tải ZIP xem trước.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleConfirmImport() {
    if (!importBatch || busyRef.current) return;
    setError("");
    setMessage("");
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/student-imports/${importBatch.id}/confirmations`,
        {
          method: "POST",
          headers: { "x-csrf-token": csrf },
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể xác nhận nhập hồ sơ.");
        return;
      }
      const confirmed = payload.data as StudentImportBatchDto;
      setShowTeachers(confirmed.rows.some((row) => Boolean(row.teacher)));
      setImportBatch(confirmed);
      setMessage(
        `Hoàn tất nhập: ${confirmed.createdCount} thành công, ${confirmed.alreadyExistsCount} đã tồn tại, ${confirmed.failedCount} thất bại/bỏ qua.`,
      );
      await refreshStudents();
    } catch {
      setError("Không thể kết nối khi xác nhận bản nhập.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function executeConfirmedProvision() {
    if (!confirmingProvisionTarget || busyRef.current) return;
    setError("");
    setMessage("");
    busyRef.current = true;
    setBusy(true);
    const target = confirmingProvisionTarget;
    setConfirmingProvisionTarget(null);

    try {
      if (target.kind === "single") {
        const response = await fetch(
          `/api/students/${target.studentId}/account-provisioning`,
          {
            method: "POST",
            headers: { "x-csrf-token": csrf },
          },
        );
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          setError(
            payload?.error?.message ??
              "Cấp tài khoản chưa thành công. Vui lòng thử lại.",
          );
          await refreshStudents();
          return;
        }
        setMessage(
          payload.data?.alreadyProvisioned
            ? `Hồ sơ ${target.studentCode} đã được cấp tài khoản trước đó.`
            : `Đã cấp tài khoản cho ${target.studentCode}. Dùng mật khẩu tạm 123456 ở lần đăng nhập đầu.`,
        );
        await refreshStudents();
      } else {
        const response = await fetch("/api/students/account-provisioning", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({ studentIds: target.studentIds }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          setError(
            payload?.error?.message ?? "Không thể cấp tài khoản cho lô.",
          );
          await refreshStudents();
          return;
        }
        const batchRes = payload.data as BatchProvisionAccountsResultDto;
        setBatchProvisionResult(batchRes);
        setMessage(
          `Kết quả cấp tài khoản cho lô: ${batchRes.provisionedCount} mới, ${batchRes.alreadyProvisionedCount} đã có, ${batchRes.conflictCount} xung đột email, ${batchRes.retryRequiredCount} cần thử lại.`,
        );
        await refreshStudents();
      }
    } catch {
      setError("Không thể kết nối khi cấp tài khoản.");
      await refreshStudents();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const createdBatchStudentIds =
    importBatch?.status === "completed"
      ? importBatch.rows
          .filter((r) => r.outcome === "created" && r.createdStudentId)
          .map((r) => r.createdStudentId!)
      : [];

  return (
    <div className="space-y-6">
      <div
        className="action-group"
        role="tablist"
        aria-label="Chế độ thêm hồ sơ"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === "single"}
          className={mode === "single" ? "primary-button" : "secondary-button"}
          onClick={() => setMode("single")}
        >
          Thêm hồ sơ
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "zip"}
          className={mode === "zip" ? "primary-button" : "secondary-button"}
          onClick={() => setMode("zip")}
        >
          Nhập từ ZIP
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "roster"}
          className={mode === "roster" ? "primary-button" : "secondary-button"}
          onClick={() => setMode("roster")}
        >
          Xếp lớp
        </button>
      </div>

      {message ? (
        <p
          className="rounded border border-emerald-300 bg-emerald-50 p-3 text-emerald-900"
          role="status"
        >
          {message}
        </p>
      ) : null}
      {error ? (
        <p
          className="rounded border border-red-300 bg-red-50 p-3 text-red-900"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {confirmingProvisionTarget ? (
        <section
          className="panel border-2 border-blue-600"
          aria-label="Xác nhận cấp tài khoản"
        >
          <h2>Xác nhận cấp tài khoản Keycloak</h2>
          <p>
            {confirmingProvisionTarget.kind === "single"
              ? `Cấp tài khoản đăng nhập bằng email ${confirmingProvisionTarget.email} cho hồ sơ ${confirmingProvisionTarget.studentCode} với mật khẩu tạm 123456 (bắt buộc đổi ở lần đăng nhập đầu)?`
              : `Cấp tài khoản cho ${confirmingProvisionTarget.studentIds.length} hồ sơ đã tạo trong lô với mật khẩu tạm 123456 (bắt buộc đổi ở lần đăng nhập đầu)?`}
          </p>
          <div className="action-group">
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={executeConfirmedProvision}
            >
              Xác nhận cấp tài khoản
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => setConfirmingProvisionTarget(null)}
            >
              Hủy
            </button>
          </div>
        </section>
      ) : null}

      {mode === "single" ? (
        <section className="panel" aria-labelledby="single-student-heading">
          <h2 id="single-student-heading">
            {teacher ? "Thêm từng giáo viên" : "Thêm từng học sinh"}
          </h2>
          <p>
            Tạo hồ sơ và khóa ảnh đại diện ngay khi lưu. Thao tác cấp tài khoản
            Keycloak được thực hiện riêng sau khi lưu hồ sơ.
          </p>
          <form onSubmit={handleSingleSubmit} className="space-y-4">
            <label className="block">
              <span className="block font-medium">Loại hồ sơ</span>
              <select
                value={teacher ? "teacher" : "student"}
                onChange={(event) =>
                  setTeacher(event.target.value === "teacher")
                }
                disabled={busy}
                className="mt-1 rounded border border-gray-300 px-3 py-2"
              >
                <option value="student">Học sinh</option>
                <option value="teacher">Giáo viên</option>
              </select>
            </label>
            <div className="grid gap-4 md:grid-cols-2">
              <label className="block">
                <span className="block font-medium">
                  {teacher ? "Mã giáo viên" : "Mã học sinh"}
                </span>
                <input
                  name="studentCode"
                  type="text"
                  required
                  maxLength={32}
                  placeholder="Ví dụ: 00101 hoặc HS001"
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                />
                {fieldErrors.student_code ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.student_code}
                  </span>
                ) : null}
              </label>

              <label className="block">
                <span className="block font-medium">Email đăng nhập</span>
                <input
                  name="email"
                  type="email"
                  required
                  maxLength={254}
                  placeholder="hs001@example.com"
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                />
                {fieldErrors.email ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.email}
                  </span>
                ) : null}
              </label>

              <label className="block">
                <span className="block font-medium">Họ và tên</span>
                <input
                  name="fullName"
                  type="text"
                  required
                  maxLength={200}
                  placeholder="Nguyễn Minh An"
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                />
                {fieldErrors.full_name ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.full_name}
                  </span>
                ) : null}
              </label>

              <label className="block">
                <span className="block font-medium">Năm sinh</span>
                <input
                  name="birthYear"
                  type="number"
                  required
                  min={1900}
                  max={2030}
                  defaultValue={2010}
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                />
                {fieldErrors.birth_year ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.birth_year}
                  </span>
                ) : null}
              </label>

              <label className="block">
                <span className="block font-medium">Giới tính</span>
                <select
                  name="gender"
                  defaultValue="nam"
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                >
                  <option value="nam">Nam</option>
                  <option value="nu">Nữ</option>
                  <option value="khac">Khác</option>
                  <option value="khong_cung_cap">Không cung cấp</option>
                </select>
                {fieldErrors.gender ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.gender}
                  </span>
                ) : null}
              </label>

              <label className="block">
                <span className="block font-medium">Lớp và năm học</span>
                <select
                  value={selectedClassKey}
                  onChange={(e) => setSelectedClassKey(e.target.value)}
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                >
                  {classes.map((cls) => (
                    <option
                      key={`${cls.schoolYear}::${cls.classCode}`}
                      value={`${cls.schoolYear}::${cls.classCode}`}
                    >
                      {cls.isUnassignedPool
                        ? `Chưa xếp lớp (Khối ${cls.gradeLevel}) · ${cls.schoolYear}`
                        : `${cls.classCode} · Khối ${cls.gradeLevel} · ${cls.schoolYear}`}
                    </option>
                  ))}
                </select>
                {fieldErrors.class_code ? (
                  <span className="text-sm text-red-700">
                    {fieldErrors.class_code}
                  </span>
                ) : null}
              </label>
            </div>

            {teacher ? (
              <div className="grid gap-4 md:grid-cols-2">
                {(
                  [
                    ["qualification", "Bằng cấp"],
                    ["subject", "Môn học"],
                  ] as const
                ).map(([name, label]) => (
                  <label key={name} className="block">
                    <span className="block font-medium">{label}</span>
                    <input
                      name={name}
                      required
                      maxLength={120}
                      className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                    />
                    {fieldErrors[name] ? (
                      <span className="text-sm text-red-700">
                        {fieldErrors[name]}
                      </span>
                    ) : null}
                  </label>
                ))}
              </div>
            ) : null}
            <div className="space-y-2">
              <label className="block">
                <span className="block font-medium">
                  Ảnh đại diện (JPEG/PNG, tối đa 2 MiB)
                </span>
                <input
                  ref={avatarInputRef}
                  name="avatar"
                  type="file"
                  accept="image/jpeg,image/png"
                  required
                  onChange={(e) => handleAvatarChange(e.target.files?.[0])}
                  className="mt-1 block w-full"
                />
              </label>
              {previewObjectUrl ? (
                <div className="flex flex-wrap items-center gap-4 rounded border border-gray-200 p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={previewObjectUrl}
                    alt={
                      teacher
                        ? "Xem trước ảnh giáo viên"
                        : "Xem trước ảnh học sinh"
                    }
                    className="h-24 w-24 rounded object-cover"
                  />
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={avatarConfirmed}
                      onChange={(e) => setAvatarConfirmed(e.target.checked)}
                    />
                    <span>
                      Tôi đã đối chiếu ảnh khớp đúng người và hiểu ảnh sẽ bị
                      khóa sau khi lưu.
                    </span>
                  </label>
                </div>
              ) : null}
            </div>

            <button type="submit" className="primary-button" disabled={busy}>
              {busy
                ? "Đang lưu…"
                : teacher
                  ? "Lưu hồ sơ giáo viên"
                  : "Lưu hồ sơ học sinh"}
            </button>
          </form>
        </section>
      ) : mode === "zip" ? (
        <section className="panel" aria-labelledby="zip-import-heading">
          <h2 id="zip-import-heading">
            Nhập học sinh hoặc giáo viên từ tệp ZIP
          </h2>
          <a
            href="/templates/t23-student-import.zip"
            download="t23-student-import.zip"
            className="secondary-button"
          >
            Tải ZIP mẫu
          </a>{" "}
          <a
            href="/templates/t23-teacher-import.zip"
            download="t23-teacher-import.zip"
            className="secondary-button"
          >
            Tải ZIP mẫu giáo viên
          </a>
          <p>
            Tệp ZIP tối đa 25 MiB (giải nén tối đa 50 MiB, tối đa 100 dòng), gồm{" "}
            <code>students.csv</code> ở gốc và các ảnh JPEG/PNG trong{" "}
            <code>avatars/</code>. Dùng mẫu tương ứng với loại hồ sơ.
          </p>
          <form onSubmit={handleZipPreview} className="space-y-4">
            <label className="block">
              <span className="block font-medium">Chọn tệp ZIP</span>
              <input
                name="file"
                type="file"
                accept=".zip,application/zip"
                required
                className="mt-1 block w-full"
              />
            </label>
            <button type="submit" className="primary-button" disabled={busy}>
              {busy ? "Đang kiểm tra ZIP…" : "Tải ZIP và xem trước"}
            </button>
          </form>
          {importBatch ? (
            <div className="mt-6 space-y-4">
              <h3>
                Xem trước bản nhập ({importBatch.sourceFilename}) —{" "}
                {importBatch.validRows}/{importBatch.totalRows} dòng hợp lệ
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-300">
                      <th className="p-2">Dòng</th>
                      <th className="p-2">Ảnh</th>
                      <th className="p-2">Mã hồ sơ</th>
                      <th className="p-2">Họ và tên</th>
                      <th className="p-2">Email</th>
                      <th className="p-2">Lớp / Năm học</th>
                      <th className="p-2">Trạng thái / Lỗi</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importBatch.rows.map((row) => {
                      const errList = Object.entries(row.fieldErrors);
                      return (
                        <tr
                          key={row.rowNumber}
                          className="border-b border-gray-200 align-top"
                        >
                          <td className="p-2">{row.rowNumber}</td>
                          <td className="p-2">
                            {row.previewAvatarUrl ? (
                              /* eslint-disable-next-line @next/next/no-img-element */
                              <img
                                src={row.previewAvatarUrl}
                                alt={`Xem trước dòng ${row.rowNumber}`}
                                className="h-12 w-12 rounded object-cover"
                              />
                            ) : (
                              <span className="text-xs text-gray-500">
                                Không có
                              </span>
                            )}
                          </td>
                          <td className="p-2">{row.studentCode || "—"}</td>
                          <td className="p-2">
                            {row.fullName || "—"}
                            {row.teacher ? (
                              <p>
                                {row.teacher.qualification} ·{" "}
                                {row.teacher.subject}
                              </p>
                            ) : null}
                          </td>
                          <td className="p-2">{row.email || "—"}</td>
                          <td className="p-2">
                            {row.classCode} ({row.schoolYear})
                          </td>
                          <td className="p-2">
                            {errList.length > 0 ? (
                              <ul className="list-disc pl-4 text-red-700">
                                {errList.map(([k, v]) => (
                                  <li key={k}>
                                    <strong>{k}:</strong> {v}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <span className="text-emerald-800">
                                {row.outcome === "pending"
                                  ? "Hợp lệ (chờ xác nhận)"
                                  : row.outcome === "created"
                                    ? "Đã lưu"
                                    : row.outcome === "already_exists"
                                      ? `Đã tồn tại (${row.outcomeCode ?? ""})`
                                      : `Thất bại (${row.outcomeCode ?? ""})`}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="action-group">
                {importBatch.status !== "completed" ? (
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy || importBatch.validRows === 0}
                    onClick={handleConfirmImport}
                  >
                    Xác nhận nhập các dòng hợp lệ
                  </button>
                ) : null}

                {createdBatchStudentIds.length > 0 ? (
                  <button
                    type="button"
                    className="primary-button"
                    disabled={busy}
                    onClick={() =>
                      setConfirmingProvisionTarget({
                        kind: "batch",
                        studentIds: createdBatchStudentIds,
                      })
                    }
                  >
                    Cấp tài khoản cho lô ({createdBatchStudentIds.length})
                  </button>
                ) : null}
              </div>

              {batchProvisionResult ? (
                <p className="text-sm">
                  Đã cấp: {batchProvisionResult.provisionedCount} · Đã có:{" "}
                  {batchProvisionResult.alreadyProvisionedCount} · Xung đột:{" "}
                  {batchProvisionResult.conflictCount} · Cần thử lại:{" "}
                  {batchProvisionResult.retryRequiredCount}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : (
        <RosterWorkspace
          key={rosterInitialClassId ?? "default"}
          csrf={csrf}
          initialClassId={rosterInitialClassId}
          onSwitchToAdmission={() => setMode("single")}
          onRosterChanged={refreshStudents}
        />
      )}

      {editingRecord && statusFilter === "active" ? (
        <ProfileEditForm
          key={`${editingRecord.id}-${editingRecord.revision}`}
          csrf={csrf}
          record={editingRecord}
          onSaved={async (updated) => {
            setEditingRecord(null);
            setMessage(
              `Đã cập nhật hồ sơ ${updated.studentCode} (${updated.fullName}).`,
            );
            await refreshStudents();
          }}
          onCancel={() => setEditingRecord(null)}
        />
      ) : null}

      {archivingTarget ? (
        <section
          className="panel border-2 border-red-600 space-y-3"
          aria-label="Xác nhận lưu trữ hồ sơ"
        >
          <h2 className="font-semibold">
            Xác nhận lưu trữ hồ sơ{" "}
            <span className="font-mono">{archivingTarget.studentCode}</span>
          </h2>
          <p className="text-sm">
            Hồ sơ: <strong>{archivingTarget.fullName}</strong> ·{" "}
            {archivingTarget.teacher ? "Giáo viên" : "Học sinh"} · Lớp hiện tại:{" "}
            <strong>{archivingTarget.className}</strong> (
            {archivingTarget.schoolYear})
          </p>
          <p className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded p-2">
            {archivingTarget.userId
              ? "Tài khoản đăng nhập liên kết sẽ bị chặn truy cập ứng dụng ngay lập tức (thu hồi mọi phiên hiện có) và đồng bộ vô hiệu hóa trên Keycloak."
              : "Hồ sơ chưa liên kết tài khoản đăng nhập sẽ chuyển sang trạng thái Đã lưu trữ ngay và rời danh sách hoạt động."}
          </p>
          {homeroomBlockClasses && homeroomBlockClasses.length > 0 ? (
            <div className="rounded border border-red-300 bg-red-50 p-3 text-sm space-y-2">
              <p className="font-medium text-red-900">
                Giáo viên đang chủ nhiệm các lớp sau — cần đổi GVCN trước khi
                lưu trữ:
              </p>
              <div className="flex flex-wrap gap-2">
                {homeroomBlockClasses.map((cls) => (
                  <button
                    key={cls.classId}
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      setRosterInitialClassId(cls.classId);
                      setMode("roster");
                      setArchivingTarget(null);
                    }}
                  >
                    Đổi GVCN lớp {cls.classCode} ({cls.schoolYear})
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <label className="block">
            <span className="block text-sm font-medium">Lý do lưu trữ</span>
            <input
              aria-label="Lý do lưu trữ"
              type="text"
              maxLength={500}
              value={archiveReason}
              onChange={(e) => setArchiveReason(e.target.value)}
              placeholder="Ví dụ: Chuyển trường / Nghỉ việc"
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
              disabled={busy}
            />
          </label>
          <div className="action-group">
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() => void executeArchiveProfile()}
            >
              {busy ? "Đang lưu trữ…" : "Xác nhận lưu trữ hồ sơ"}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                setArchivingTarget(null);
                setArchiveReason("");
                setHomeroomBlockClasses(null);
              }}
            >
              Hủy
            </button>
          </div>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="students-list-heading">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h2 id="students-list-heading">
            {showTeachers ? "Danh sách giáo viên" : "Danh sách học sinh"} (
            {visibleProfiles.length})
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            <label>
              <span className="mr-2">Tìm hồ sơ</span>
              <input
                type="search"
                value={profileQuery}
                onChange={(event) => setProfileQuery(event.target.value)}
                placeholder="Mã, họ tên, email hoặc lớp"
                className="rounded border border-gray-300 px-2 py-1"
              />
            </label>
            <label>
              <span className="mr-2">Loại</span>
              <select
                aria-label="Danh mục đang xem"
                value={showTeachers ? "teacher" : "student"}
                onChange={(event) =>
                  setShowTeachers(event.target.value === "teacher")
                }
                className="rounded border border-gray-300 px-2 py-1"
              >
                <option value="student">Học sinh</option>
                <option value="teacher">Giáo viên</option>
              </select>
            </label>
            <label>
              <span className="mr-2">Trạng thái</span>
              <select
                aria-label="Lọc trạng thái hồ sơ"
                value={statusFilter}
                onChange={(event) =>
                  void handleStatusFilterChange(
                    event.target.value === "archived" ? "archived" : "active",
                  )
                }
                className="rounded border border-gray-300 px-2 py-1"
              >
                <option value="active">Hoạt động</option>
                <option value="archived">Đã lưu trữ</option>
              </select>
            </label>
          </div>
        </div>
        {listLoading ? <p role="status">Đang tải danh sách hồ sơ…</p> : null}
        {listError ? (
          <p role="alert">
            {listError}{" "}
            <button
              type="button"
              className="secondary-button"
              onClick={() => void refreshStudents()}
            >
              Tải lại
            </button>
          </p>
        ) : null}
        {!listLoading && !listError && visibleProfiles.length === 0 ? (
          <p role="status">Không tìm thấy hồ sơ phù hợp.</p>
        ) : null}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-gray-300">
                <th className="p-2">Ảnh</th>
                <th className="p-2">
                  {showTeachers ? "Mã giáo viên" : "Mã HS"}
                </th>
                <th className="p-2">Họ và tên</th>
                <th className="p-2">Email</th>
                <th className="p-2">Lớp / Năm học</th>
                <th className="p-2">Giới tính / Năm sinh</th>
                <th className="p-2">Tài khoản</th>
                <th className="p-2">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {visibleProfiles.map((student) => (
                <tr
                  key={student.id}
                  className="border-b border-gray-200 align-middle"
                >
                  <td className="p-2">
                    {student.avatarUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={student.avatarUrl}
                        alt={`Ảnh ${student.fullName}`}
                        className="h-12 w-12 rounded object-cover"
                      />
                    ) : (
                      <span className="text-xs text-gray-500">Fixture cũ</span>
                    )}
                  </td>
                  <td className="p-2 font-mono">{student.studentCode}</td>
                  <td className="p-2">
                    {student.fullName}
                    {student.teacher ? (
                      <p>
                        {student.teacher.qualification} ·{" "}
                        {student.teacher.subject}
                      </p>
                    ) : null}
                  </td>
                  <td className="p-2">{student.email ?? "—"}</td>
                  <td className="p-2">
                    {student.className} (Khối {student.gradeLevel}) ·{" "}
                    {student.schoolYear}
                  </td>
                  <td className="p-2">
                    {student.gender
                      ? `${GENDER_LABELS[student.gender] ?? student.gender} · ${student.birthYear ?? "—"}`
                      : "—"}
                  </td>
                  <td className="p-2">
                    <div>
                      {PROVISIONING_LABELS[student.accountProvisioningStatus]}
                    </div>
                    {statusFilter === "archived" ? (
                      <div className="mt-1 text-xs">
                        <span className="font-medium">
                          {
                            KEYCLOAK_LOCK_LABELS[
                              student.keycloakLockStatus ?? "not_applicable"
                            ]
                          }
                        </span>
                        {student.archiveReason ? (
                          <p className="text-gray-600">
                            Lý do: {student.archiveReason}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td className="p-2">
                    {statusFilter === "active" ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busy}
                          onClick={() => {
                            setEditingRecord(student);
                            setArchivingTarget(null);
                            setError("");
                          }}
                        >
                          Sửa
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busy}
                          onClick={() => {
                            setArchivingTarget(student);
                            setArchiveReason("");
                            setHomeroomBlockClasses(null);
                            setEditingRecord(null);
                            setError("");
                          }}
                        >
                          Lưu trữ hồ sơ
                        </button>
                        {student.email &&
                        student.accountProvisioningStatus !== "provisioned" ? (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={busy}
                            onClick={() =>
                              setConfirmingProvisionTarget({
                                kind: "single",
                                studentId: student.id,
                                studentCode: student.studentCode,
                                email: student.email!,
                              })
                            }
                          >
                            {student.accountProvisioningStatus ===
                            "retry_required"
                              ? "Thử lại cấp tài khoản"
                              : "Cấp tài khoản"}
                          </button>
                        ) : student.accountProvisioningStatus ===
                          "provisioned" ? (
                          <span className="text-xs text-emerald-800 self-center">
                            Đã liên kết
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {student.keycloakLockStatus === "retry_required" ||
                        student.keycloakLockStatus === "pending" ||
                        student.keycloakLockStatus === "processing" ||
                        (student.keycloakLockStatus === "failed" &&
                          student.keycloakLockErrorCode !==
                            "ISSUER_MISMATCH") ? (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={busy}
                            onClick={() =>
                              void handleRetryKeycloakLock(student)
                            }
                          >
                            Thử khóa lại Keycloak
                          </button>
                        ) : (
                          <span className="text-xs text-gray-600">Chỉ đọc</span>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
