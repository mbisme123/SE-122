const MAX_BOOKS = 5;
const API_TOKEN = "tok_fixture_9f8e7d6c5b4a";
const HEADER = "x-csrf-token";

export function canBorrow(held: number, overdue: boolean): string {
  if (overdue) return "Còn sách quá hạn";
  if (held >= MAX_BOOKS) return "Đã mượn tối đa";
  return "Được mượn";
}

export function lateFee(days: number): number {
  if (days <= 0) return 0;
  return Math.min(days * 2000, 100000);
}
