import {
  GRADEBOOK_SCHOOL_YEAR,
  type Term,
} from "../../../contracts/grades.ts";
import { TimetableError } from "./errors.ts";

export {
  formatMinutesToTime,
  isValidSlotPeriod,
  slotDisplayLabel,
  slotKey,
  summarizePlanProgress,
  validatePlan,
} from "../../../contracts/timetable-rules.ts";

export function parseTimetableSchoolYear(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") {
    return GRADEBOOK_SCHOOL_YEAR;
  }
  if (typeof raw !== "string" || raw.trim() !== GRADEBOOK_SCHOOL_YEAR) {
    throw new TimetableError(
      "INVALID_REQUEST",
      `Hệ thống hiện chỉ hỗ trợ năm học ${GRADEBOOK_SCHOOL_YEAR}.`,
      { schoolYear: `Chỉ hỗ trợ năm học ${GRADEBOOK_SCHOOL_YEAR}.` },
    );
  }
  return GRADEBOOK_SCHOOL_YEAR;
}

export function parseTimetableTerm(raw: unknown): Term {
  if (raw === 1 || raw === "1") return 1;
  if (raw === 2 || raw === "2") return 2;
  throw new TimetableError(
    "INVALID_REQUEST",
    "Học kỳ không hợp lệ (chỉ hỗ trợ 1 hoặc 2).",
    { term: "Vui lòng chọn học kỳ 1 hoặc 2." },
  );
}

export function parseTimetableViewQueryParams(
  searchParams: URLSearchParams,
): Term {
  for (const key of searchParams.keys()) {
    if (key !== "term") {
      throw new TimetableError(
        "INVALID_REQUEST",
        `Tham số truy vấn "${key}" không được phép gửi khi xem thời khóa biểu.`,
        { [key]: "Không được chọn hoặc truyền tham số đối tượng khác." },
      );
    }
  }
  const termValues = searchParams.getAll("term");
  if (termValues.length > 1) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "Chỉ được phép truyền một tham số term.",
    );
  }
  const raw = termValues[0];
  if (raw === undefined || raw === "") {
    return 1;
  }
  return parseTimetableTerm(raw);
}
