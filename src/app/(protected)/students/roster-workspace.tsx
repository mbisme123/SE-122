"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ROSTER_MAX_CLASS_CAPACITY,
  type ClassRosterResponseDto,
  type ClassSummaryDto,
  type ClassesOverviewResponseDto,
  type EnrollSingleStudentResultDto,
  type RosterImportConfirmResultDto,
  type RosterImportDto,
} from "../../../contracts/rosters.ts";

type Props = {
  csrf: string;
  onSwitchToAdmission?: () => void;
  onRosterChanged?: () => Promise<void> | void;
};

type PendingTransferPrompt = {
  studentId?: string;
  studentCode: string;
  fullName: string;
  fromClassCode: string;
  toClassCode: string;
  studentRevision: number;
};

function formatClassOriginLabel(classCode: string | null): string {
  if (!classCode) return "—";
  if (classCode.startsWith("CHUA_XEP_")) {
    return `Chưa xếp lớp (${classCode.replace("CHUA_XEP_", "Khối ")})`;
  }
  return classCode;
}

export default function RosterWorkspace({
  csrf,
  onSwitchToAdmission,
  onRosterChanged,
}: Props) {
  const [overview, setOverview] = useState<ClassesOverviewResponseDto | null>(
    null,
  );
  const [selectedClassId, setSelectedClassId] = useState<string>("");
  const selectedClassRef = useRef("");
  const rosterRequest = useRef<AbortController | null>(null);
  const [roster, setRoster] = useState<ClassRosterResponseDto | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [loadingRoster, setLoadingRoster] = useState(false);

  const [selectedTeacherId, setSelectedTeacherId] = useState<string>("");
  const [studentQuery, setStudentQuery] = useState<string>("");
  const [selectedStudentId, setSelectedStudentId] = useState<string>("");
  const [pendingTransfer, setPendingTransfer] =
    useState<PendingTransferPrompt | null>(null);

  const [csvImportBatch, setCsvImportBatch] = useState<RosterImportDto | null>(
    null,
  );
  const [confirmedTransferCodes, setConfirmedTransferCodes] = useState<
    Record<string, boolean>
  >({});

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loadRoster = useCallback(async (classId: string) => {
    if (!classId) return;
    rosterRequest.current?.abort();
    const controller = new AbortController();
    rosterRequest.current = controller;
    selectedClassRef.current = classId;
    setSelectedClassId(classId);
    setRoster(null);
    setLoadingRoster(true);
    try {
      const response = await fetch(`/api/classes/${classId}/roster`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể tải danh sách lớp.");
        return;
      }
      const data = payload.data as ClassRosterResponseDto;
      setRoster(data);
      setSelectedTeacherId(data.classInfo.homeroomTeacher?.teacherId ?? "");
      setSelectedStudentId("");
      setPendingTransfer(null);
    } catch {
      if (!controller.signal.aborted) {
        setError("Không thể kết nối để tải dữ liệu lớp học.");
      }
    } finally {
      if (rosterRequest.current === controller) {
        rosterRequest.current = null;
        setLoadingRoster(false);
      }
    }
  }, []);

  const loadOverview = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const response = await fetch("/api/classes?schoolYear=2026-2027", {
          cache: "no-store",
          signal,
        });
        const payload = await response.json().catch(() => ({}));
        if (signal?.aborted) return;
        if (!response.ok) {
          setError(payload?.error?.message ?? "Không thể tải danh sách 6 lớp.");
          return;
        }
        const data = payload.data as ClassesOverviewResponseDto;
        setOverview(data);
        const currentId = selectedClassRef.current;
        const targetId = data.classes.some((cls) => cls.id === currentId)
          ? currentId
          : data.classes[0]?.id;
        if (targetId) await loadRoster(targetId);
      } catch {
        if (!signal?.aborted) {
          setError("Không thể kết nối để tải danh sách lớp.");
        }
      } finally {
        if (!signal?.aborted) setLoadingOverview(false);
      }
    },
    [loadRoster],
  );

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void loadOverview(controller.signal);
    });
    return () => {
      controller.abort();
      rosterRequest.current?.abort();
      rosterRequest.current = null;
    };
  }, [loadOverview]);

  async function handleSelectClass(classId: string) {
    if (busyRef.current || loadingOverview) return;
    setError("");
    setMessage("");
    setCsvImportBatch(null);
    setConfirmedTransferCodes({});
    setPendingTransfer(null);
    setStudentQuery("");
    await loadRoster(classId);
  }

  async function handleSaveHomeroomTeacher() {
    if (
      !roster ||
      !selectedTeacherId ||
      rosterRequest.current ||
      busyRef.current
    )
      return;
    setError("");
    setMessage("");
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/classes/${roster.classInfo.id}/homeroom-teacher`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            teacherId: selectedTeacherId,
            expectedRevision: roster.classInfo.homeroomTeacher?.revision ?? 0,
          }),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          payload?.error?.message ?? "Không thể lưu giáo viên chủ nhiệm.",
        );
        return;
      }
      const updatedClass = payload.data as ClassSummaryDto;
      setMessage(
        `Đã lưu giáo viên chủ nhiệm ${updatedClass.homeroomTeacher?.fullName ?? ""} cho lớp ${updatedClass.classCode}. Hiện có thể thêm học sinh hoặc nhập CSV.`,
      );
      await loadOverview();
    } catch {
      setError("Không thể kết nối khi lưu giáo viên chủ nhiệm.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function submitSingleEnrollment(confirmTransfer: boolean) {
    if (!roster || rosterRequest.current || busyRef.current) return;
    const trimmedQuery = studentQuery.trim();
    const targetStudentId =
      selectedStudentId ||
      (pendingTransfer ? pendingTransfer.studentId : undefined);
    const targetStudentCode = targetStudentId
      ? undefined
      : pendingTransfer?.studentCode || trimmedQuery || undefined;

    if (!targetStudentId && !targetStudentCode) {
      setError("Vui lòng chọn học sinh từ danh sách hoặc nhập mã học sinh.");
      return;
    }

    setError("");
    setMessage("");
    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/classes/${roster.classInfo.id}/enrollments`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            ...(targetStudentId ? { studentId: targetStudentId } : {}),
            ...(targetStudentCode ? { studentCode: targetStudentCode } : {}),
            ...(confirmTransfer && pendingTransfer
              ? { expectedStudentRevision: pendingTransfer.studentRevision }
              : {}),
          }),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (
        response.status === 409 &&
        payload?.error?.code === "CLASS_TRANSFER_CONFIRMATION_REQUIRED" &&
        payload?.error?.details
      ) {
        const details = payload.error.details as PendingTransferPrompt;
        setPendingTransfer(details);
        return;
      }
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể xếp học sinh vào lớp.");
        return;
      }

      const result = payload.data as EnrollSingleStudentResultDto;
      setPendingTransfer(null);
      setStudentQuery("");
      setSelectedStudentId("");
      setMessage(
        result.transferredFromClassCode
          ? `Đã chuyển học sinh ${result.student.fullName} (${result.student.studentCode}) từ ${result.transferredFromClassCode} sang lớp ${result.classInfo.classCode}.`
          : `Đã xếp học sinh ${result.student.fullName} (${result.student.studentCode}) vào lớp ${result.classInfo.classCode}.`,
      );
      await loadOverview();
      await onRosterChanged?.();
    } catch {
      setError("Không thể kết nối khi thêm học sinh vào lớp.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleCsvPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!roster || rosterRequest.current || busyRef.current) return;
    setError("");
    setMessage("");
    const form = new FormData(event.currentTarget);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Vui lòng chọn tệp CSV có cột student_code.");
      return;
    }

    busyRef.current = true;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/classes/${roster.classInfo.id}/roster-imports`,
        {
          method: "POST",
          headers: { "x-csrf-token": csrf },
          body: form,
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể đọc tệp CSV xếp lớp.");
        return;
      }
      const preview = payload.data as RosterImportDto;
      setCsvImportBatch(preview);
      const initialTransferSelection: Record<string, boolean> = {};
      for (const row of preview.rows) {
        if (row.action === "transfer") {
          initialTransferSelection[row.studentCode] = true;
        }
      }
      setConfirmedTransferCodes(initialTransferSelection);
      setMessage(
        `Đã kiểm tra ${preview.summary.totalRows} dòng: ${preview.summary.readyEnrollCount} thêm mới, ${preview.summary.transferCount} cần xác nhận chuyển lớp, ${preview.summary.alreadyInClassCount} đã ở trong lớp, ${preview.summary.invalidCount} dòng lỗi.`,
      );
    } catch {
      setError("Không thể kết nối khi tải tệp CSV xem trước.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleConfirmCsvImport() {
    if (!roster || !csvImportBatch || rosterRequest.current || busyRef.current)
      return;
    setError("");
    setMessage("");
    busyRef.current = true;
    setBusy(true);
    try {
      const selectedTransfers = Object.entries(confirmedTransferCodes)
        .filter(([, checked]) => checked)
        .map(([code]) => code);

      const response = await fetch(
        `/api/classes/${roster.classInfo.id}/roster-imports/${csvImportBatch.id}/confirmations`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            confirmedTransferStudentCodes: selectedTransfers,
          }),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (
          payload?.error?.code === "ROSTER_IMPORT_INVALID_STATE" ||
          payload?.error?.code === "ROSTER_IMPORT_EXPIRED"
        ) {
          setCsvImportBatch(null);
          setConfirmedTransferCodes({});
        }
        setError(
          payload?.error?.message ?? "Không thể xác nhận nhập CSV xếp lớp.",
        );
        return;
      }
      const confirmed = payload.data as RosterImportConfirmResultDto;
      setCsvImportBatch(confirmed.importBatch);
      setMessage(
        `Hoàn tất nhập CSV lớp ${confirmed.classInfo.classCode}: thêm mới ${confirmed.enrolledCount}, chuyển lớp ${confirmed.transferredCount}, đã có sẵn ${confirmed.alreadyInClassCount}, bỏ qua ${confirmed.skippedCount}.`,
      );
      await loadOverview();
      await onRosterChanged?.();
    } catch {
      setError("Không thể kết nối khi xác nhận nhập CSV.");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function handleDownloadCsvTemplate() {
    const bomAndContent = "\uFEFFstudent_code\n00101\n00102\n";
    const blob = new Blob([bomAndContent], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "roster-template.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  const classesByGrade = useMemo(() => {
    const groups: Record<10 | 11 | 12, ClassSummaryDto[]> = {
      10: [],
      11: [],
      12: [],
    };
    for (const cls of overview?.classes ?? []) {
      groups[cls.gradeLevel].push(cls);
    }
    return groups;
  }, [overview]);

  const filteredEligibleStudents = useMemo(() => {
    const list = roster?.eligibleStudents ?? [];
    const q = studentQuery.trim().toLowerCase();
    if (!q) return list.slice(0, 50);
    return list
      .filter(
        (st) =>
          st.studentCode.toLowerCase().includes(q) ||
          st.fullName.toLowerCase().includes(q),
      )
      .slice(0, 50);
  }, [roster, studentQuery]);

  const totalEnrolled = useMemo(
    () =>
      (overview?.classes ?? []).reduce(
        (sum, cls) => sum + cls.activeStudentCount,
        0,
      ),
    [overview],
  );
  const totalHomeroomAssigned = useMemo(
    () =>
      (overview?.classes ?? []).filter((cls) => cls.homeroomTeacher !== null)
        .length,
    [overview],
  );

  if (loadingOverview && !overview) {
    return (
      <section className="panel" aria-label="Đang tải danh sách lớp">
        <p>Đang tải danh sách 6 lớp năm học 2026-2027…</p>
      </section>
    );
  }

  const selectedClass = roster?.classInfo ?? null;
  const enrollmentEnabled = Boolean(selectedClass?.enrollmentEnabled);
  const maxCapacity = selectedClass?.maxCapacity ?? ROSTER_MAX_CLASS_CAPACITY;
  const isClassFull = (selectedClass?.activeStudentCount ?? 0) >= maxCapacity;

  return (
    <div className="space-y-6">
      <section className="panel" aria-labelledby="roster-overview-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="roster-overview-heading">
              Xếp lớp năm học {overview?.schoolYear ?? "2026-2027"} (tối đa 20
              học sinh/lớp)
            </h2>
            <p className="text-sm text-gray-700">
              Tổng sĩ số 6 lớp: <strong>{totalEnrolled} / 120</strong> · Đã có
              giáo viên chủ nhiệm:{" "}
              <strong>
                {totalHomeroomAssigned} / {overview?.classes.length ?? 6}
              </strong>{" "}
              lớp
            </p>
          </div>
          <button
            type="button"
            className="secondary-button"
            disabled={busy || loadingOverview}
            onClick={() => {
              setLoadingOverview(true);
              void loadOverview();
            }}
          >
            Làm mới
          </button>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-3">
          {([10, 11, 12] as const).map((grade) => (
            <div key={grade} className="space-y-2">
              <h3 className="text-sm font-semibold text-gray-700">
                Khối {grade}
              </h3>
              <div className="space-y-2">
                {classesByGrade[grade].map((cls) => {
                  const isSelected = cls.id === selectedClassId;
                  return (
                    <button
                      key={cls.id}
                      type="button"
                      onClick={() => void handleSelectClass(cls.id)}
                      disabled={busy || loadingOverview}
                      aria-pressed={isSelected}
                      className={`w-full rounded border p-3 text-left transition ${
                        isSelected
                          ? "border-blue-700 bg-blue-50"
                          : "border-gray-300 bg-white hover:border-gray-400"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{cls.classCode}</span>
                        <span className="text-sm font-medium">
                          {cls.activeStudentCount} / {cls.maxCapacity} HS (còn{" "}
                          {Math.max(
                            0,
                            cls.maxCapacity - cls.activeStudentCount,
                          )}{" "}
                          chỗ)
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-gray-700">
                        {cls.homeroomTeacher
                          ? `GVCN: ${cls.homeroomTeacher.fullName} · ${cls.homeroomTeacher.subject}`
                          : "Chưa có giáo viên chủ nhiệm"}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {overview && overview.outOfScopeClasses.length > 0 ? (
          <div className="mt-4 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            <p className="font-medium">
              Học sinh ngoài 6 lớp chuẩn năm {overview.schoolYear} (cần đối soát
              hoặc xếp lớp):
            </p>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-amber-300">
                    <th className="p-1.5">Lớp / Nhóm</th>
                    <th className="p-1.5">Khối</th>
                    <th className="p-1.5">Loại</th>
                    <th className="p-1.5">Số học sinh</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.outOfScopeClasses.map((item) => (
                    <tr
                      key={`${item.schoolYear}-${item.classCode}`}
                      className="border-b border-amber-200"
                    >
                      <td className="p-1.5 font-medium">
                        {formatClassOriginLabel(item.classCode)}
                      </td>
                      <td className="p-1.5">Khối {item.gradeLevel}</td>
                      <td className="p-1.5">
                        {item.isUnassignedPool
                          ? "Hàng đợi chưa xếp lớp"
                          : "Lớp ngoài phạm vi 6 lớp"}
                      </td>
                      <td className="p-1.5">{item.activeStudentCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </section>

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

      {loadingRoster ? <p role="status">Đang tải danh sách lớp…</p> : null}
      {!loadingOverview && roster && selectedClass?.id === selectedClassId ? (
        <section
          className="panel space-y-6"
          aria-labelledby="class-detail-heading"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-3">
            <div>
              <h2 id="class-detail-heading">
                Lớp {selectedClass.classCode} · Khối {selectedClass.gradeLevel}{" "}
                ({selectedClass.schoolYear})
              </h2>
              <p className="text-sm text-gray-700">
                Sĩ số hiện tại:{" "}
                <strong>
                  {selectedClass.activeStudentCount} /{" "}
                  {selectedClass.maxCapacity}
                </strong>{" "}
                học sinh
              </p>
            </div>
          </div>

          {/* Step 1: Homeroom Teacher Assignment */}
          <div className="rounded border border-gray-200 p-4">
            <h3 className="font-semibold">
              Bước 1: Phân công Giáo viên chủ nhiệm (GVCN)
            </h3>
            <p className="mt-1 text-sm text-gray-700">
              {selectedClass.homeroomTeacher
                ? `Đang phụ trách: ${selectedClass.homeroomTeacher.fullName} · ${selectedClass.homeroomTeacher.subject} (${selectedClass.homeroomTeacher.qualification})`
                : "Chưa có giáo viên chủ nhiệm. Phải lưu giáo viên chủ nhiệm trước khi thêm hoặc nhập học sinh."}
            </p>
            {(overview?.teachers ?? []).length === 0 ? (
              <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                Chưa có hồ sơ giáo viên nào trong hệ thống.{" "}
                {onSwitchToAdmission ? (
                  <button
                    type="button"
                    className="underline font-medium"
                    onClick={onSwitchToAdmission}
                  >
                    Tạo hồ sơ giáo viên ở tab Thêm hồ sơ
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <label className="min-w-[240px] flex-1">
                  <span className="block text-sm font-medium">
                    Chọn giáo viên chủ nhiệm
                  </span>
                  <select
                    aria-label="Chọn giáo viên chủ nhiệm"
                    value={selectedTeacherId}
                    onChange={(e) => setSelectedTeacherId(e.target.value)}
                    className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                    disabled={busy}
                  >
                    <option value="">-- Chọn giáo viên --</option>
                    {(overview?.teachers ?? []).map((teacher) => {
                      const assignedElsewhere =
                        teacher.assignedClassId &&
                        teacher.assignedClassId !== selectedClass.id;
                      return (
                        <option
                          key={teacher.id}
                          value={teacher.id}
                          disabled={Boolean(assignedElsewhere)}
                        >
                          {teacher.fullName} · {teacher.subject}
                          {assignedElsewhere
                            ? ` (Đang chủ nhiệm ${teacher.assignedClassCode})`
                            : ""}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <button
                  type="button"
                  className="primary-button"
                  disabled={busy || !selectedTeacherId}
                  onClick={() => void handleSaveHomeroomTeacher()}
                >
                  Lưu giáo viên chủ nhiệm
                </button>
              </div>
            )}
          </div>

          {!enrollmentEnabled ? (
            <div
              className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
              role="note"
            >
              Chưa lưu giáo viên chủ nhiệm cho lớp{" "}
              <strong>{selectedClass.classCode}</strong>. Chức năng{" "}
              <strong>Thêm học sinh</strong> và{" "}
              <strong>Nhập CSV xếp lớp</strong> đang bị khóa cho đến khi bạn lưu
              GVCN ở Bước 1.
            </div>
          ) : null}

          {/* Step 2: Student Placement */}
          <div className="grid gap-4 md:grid-cols-2">
            {/* Single enrollment */}
            <div className="rounded border border-gray-200 p-4 space-y-3">
              <h3 className="font-semibold">
                Bước 2A: Thêm từng học sinh (Khối {selectedClass.gradeLevel})
              </h3>
              <label className="block">
                <span className="block text-sm font-medium">
                  Tìm theo mã học sinh hoặc họ tên
                </span>
                <input
                  type="text"
                  value={studentQuery}
                  onChange={(e) => {
                    setStudentQuery(e.target.value);
                    setSelectedStudentId("");
                    setPendingTransfer(null);
                  }}
                  placeholder="Ví dụ: 00101 hoặc Nguyễn Minh An"
                  disabled={!enrollmentEnabled || busy}
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                />
              </label>

              <label className="block">
                <span className="block text-sm font-medium">
                  Chọn học sinh đủ điều kiện ({filteredEligibleStudents.length})
                </span>
                <select
                  aria-label="Chọn học sinh để xếp vào lớp"
                  value={selectedStudentId}
                  onChange={(e) => {
                    setSelectedStudentId(e.target.value);
                    setPendingTransfer(null);
                  }}
                  disabled={!enrollmentEnabled || busy}
                  className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                >
                  <option value="">
                    -- Chọn từ danh sách hoặc nhập mã trực tiếp ở trên --
                  </option>
                  {filteredEligibleStudents.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.studentCode} — {st.fullName} (
                      {formatClassOriginLabel(st.classCode)})
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className="primary-button"
                disabled={
                  !enrollmentEnabled ||
                  busy ||
                  isClassFull ||
                  (!selectedStudentId && !studentQuery.trim())
                }
                onClick={() => void submitSingleEnrollment(false)}
              >
                {isClassFull ? "Lớp đã đủ 20/20" : "Thêm học sinh vào lớp"}
              </button>

              {pendingTransfer ? (
                <div className="rounded border-2 border-blue-600 bg-blue-50 p-3 text-sm space-y-2">
                  <p>
                    Học sinh{" "}
                    <strong>
                      {pendingTransfer.fullName} ({pendingTransfer.studentCode})
                    </strong>{" "}
                    đang ở lớp{" "}
                    <strong>
                      {formatClassOriginLabel(pendingTransfer.fromClassCode)}
                    </strong>
                    . Bạn có chắc muốn chuyển sang lớp{" "}
                    <strong>{pendingTransfer.toClassCode}</strong>?
                  </p>
                  <div className="action-group">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={busy}
                      onClick={() => void submitSingleEnrollment(true)}
                    >
                      Xác nhận chuyển lớp
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => setPendingTransfer(null)}
                    >
                      Hủy
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* CSV import */}
            <div className="rounded border border-gray-200 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">
                  Bước 2B: Nhập CSV xếp lớp (chỉ cột <code>student_code</code>)
                </h3>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={handleDownloadCsvTemplate}
                >
                  Tải CSV mẫu
                </button>
              </div>
              <p className="text-xs text-gray-700">
                Tệp CSV UTF-8 tối đa 64 KiB, tối đa 100 dòng, tiêu đề{" "}
                <code>student_code</code>. Giữ nguyên số 0 ở đầu mã học sinh.
              </p>
              <form onSubmit={handleCsvPreview} className="space-y-3">
                <label className="block">
                  <span className="block text-sm font-medium">
                    Chọn tệp CSV
                  </span>
                  <input
                    name="file"
                    type="file"
                    accept=".csv,text/csv"
                    disabled={!enrollmentEnabled || busy}
                    className="mt-1 block w-full text-sm"
                  />
                </label>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={!enrollmentEnabled || busy}
                >
                  Tải CSV và xem trước
                </button>
              </form>
            </div>
          </div>

          {csvImportBatch ? (
            <div className="rounded border border-gray-300 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">
                  Xem trước CSV ({csvImportBatch.sourceFilename}) —{" "}
                  {csvImportBatch.summary.readyEnrollCount} thêm mới ·{" "}
                  {csvImportBatch.summary.transferCount} chuyển lớp ·{" "}
                  {csvImportBatch.summary.alreadyInClassCount} đã ở trong lớp ·{" "}
                  {csvImportBatch.summary.invalidCount} lỗi
                </h3>
                <span className="text-xs text-gray-700">
                  Còn trống: {csvImportBatch.summary.availableSlots} chỗ
                </span>
              </div>

              {csvImportBatch.summary.willExceedCapacity &&
              csvImportBatch.status === "preview" ? (
                <p className="rounded border border-red-300 bg-red-50 p-2 text-sm text-red-900">
                  Cảnh báo: tổng số thêm mới và chuyển lớp vượt quá số chỗ còn
                  trống ({csvImportBatch.summary.availableSlots} chỗ). Bỏ tick
                  bớt dòng chuyển lớp hoặc chọn tệp nhỏ hơn trước khi xác nhận.
                </p>
              ) : null}

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-300">
                      <th className="p-2">Dòng</th>
                      <th className="p-2">Mã HS</th>
                      <th className="p-2">Họ và tên</th>
                      <th className="p-2">Phân loại / Hành động</th>
                      <th className="p-2">Kết quả</th>
                    </tr>
                  </thead>
                  <tbody>
                    {csvImportBatch.rows.map((row) => (
                      <tr
                        key={`${row.rowNumber}-${row.studentCode}`}
                        className="border-b border-gray-200"
                      >
                        <td className="p-2">{row.rowNumber}</td>
                        <td className="p-2 font-mono">{row.studentCode}</td>
                        <td className="p-2">{row.fullName ?? "—"}</td>
                        <td className="p-2">
                          {row.action === "enroll" ? (
                            <span className="text-emerald-800">
                              Thêm vào lớp (từ{" "}
                              {formatClassOriginLabel(row.fromClassCode)})
                            </span>
                          ) : row.action === "transfer" ? (
                            <label className="inline-flex items-center gap-2">
                              <input
                                type="checkbox"
                                disabled={
                                  csvImportBatch.status !== "preview" || busy
                                }
                                checked={
                                  confirmedTransferCodes[row.studentCode] ??
                                  false
                                }
                                onChange={(e) =>
                                  setConfirmedTransferCodes((prev) => ({
                                    ...prev,
                                    [row.studentCode]: e.target.checked,
                                  }))
                                }
                              />
                              <span>
                                Xác nhận chuyển từ{" "}
                                <strong>{row.fromClassCode}</strong> sang{" "}
                                <strong>{csvImportBatch.classCode}</strong>
                              </span>
                            </label>
                          ) : row.action === "already_in_class" ? (
                            <span className="text-gray-700">
                              Đã ở trong lớp
                            </span>
                          ) : (
                            <span className="text-red-700">
                              {row.errorMessage ?? row.errorCode}{" "}
                              {row.errorCode === "STUDENT_NOT_FOUND" &&
                              onSwitchToAdmission ? (
                                <button
                                  type="button"
                                  className="underline font-medium"
                                  onClick={onSwitchToAdmission}
                                >
                                  Tạo hồ sơ
                                </button>
                              ) : null}
                            </span>
                          )}
                        </td>
                        <td className="p-2">
                          {row.outcome === "pending"
                            ? "Chờ xác nhận"
                            : row.outcome === "enrolled"
                              ? "Đã thêm vào lớp"
                              : row.outcome === "transferred"
                                ? "Đã chuyển lớp"
                                : row.outcome === "already_in_class"
                                  ? "Đã có sẵn"
                                  : `Bỏ qua (${row.outcomeCode ?? ""})`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {csvImportBatch.status === "preview" ? (
                <button
                  type="button"
                  className="primary-button"
                  disabled={
                    busy ||
                    !enrollmentEnabled ||
                    (csvImportBatch.summary.readyEnrollCount === 0 &&
                      Object.values(confirmedTransferCodes).every((v) => !v))
                  }
                  onClick={() => void handleConfirmCsvImport()}
                >
                  Xác nhận xếp lớp từ CSV
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Class Roster Table */}
          <div className="space-y-2">
            <h3 className="font-semibold">
              Danh sách học sinh lớp {selectedClass.classCode} (
              {roster.students.length} / {selectedClass.maxCapacity})
            </h3>
            {roster.students.length === 0 ? (
              <p className="text-sm text-gray-600">
                Chưa có học sinh nào trong lớp này.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-gray-300">
                      <th className="p-2">STT</th>
                      <th className="p-2">Mã HS</th>
                      <th className="p-2">Họ và tên</th>
                      <th className="p-2">Email</th>
                      <th className="p-2">Tài khoản</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roster.students.map((st, idx) => (
                      <tr key={st.id} className="border-b border-gray-200">
                        <td className="p-2">{idx + 1}</td>
                        <td className="p-2 font-mono">{st.studentCode}</td>
                        <td className="p-2">{st.fullName}</td>
                        <td className="p-2">{st.email || "—"}</td>
                        <td className="p-2">{st.accountProvisioningStatus}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Transfer logs */}
          {roster.transferLogs.length > 0 ? (
            <div className="space-y-2">
              <h3 className="font-semibold">Lịch sử chuyển lớp gần đây</h3>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-gray-300">
                      <th className="p-1.5">Mã HS</th>
                      <th className="p-1.5">Họ tên</th>
                      <th className="p-1.5">Từ lớp</th>
                      <th className="p-1.5">Sang lớp</th>
                      <th className="p-1.5">Nguồn</th>
                      <th className="p-1.5">Người thực hiện</th>
                      <th className="p-1.5">Thời gian</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roster.transferLogs.map((log) => (
                      <tr key={log.id} className="border-b border-gray-200">
                        <td className="p-1.5 font-mono">{log.studentCode}</td>
                        <td className="p-1.5">{log.fullName}</td>
                        <td className="p-1.5">{log.fromClassCode}</td>
                        <td className="p-1.5">{log.toClassCode}</td>
                        <td className="p-1.5">
                          {log.source === "csv_import" ? "CSV" : "Thủ công"}
                        </td>
                        <td className="p-1.5">{log.actorName}</td>
                        <td className="p-1.5">
                          {new Date(log.createdAt).toLocaleString("vi-VN")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
