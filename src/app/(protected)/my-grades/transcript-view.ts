import type { GradeCellDto, GradeCellStatus } from "../../../contracts/grades.ts";

export function formatTranscriptCell(cell: GradeCellDto): {
  label: string;
  kind: GradeCellStatus;
} {
  if (cell.status === "scored" && cell.score !== null) {
    return { label: String(cell.score), kind: "scored" };
  }
  if (cell.status === "voided") {
    return { label: "Đã hủy", kind: "voided" };
  }
  return { label: "Chưa nhập", kind: "empty" };
}

export function formatTranscriptTotal(formatted: string | null): string {
  return formatted ?? "Chưa đủ điểm";
}
