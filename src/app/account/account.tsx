"use client";

import Link from "next/link";
import { useState } from "react";

type User = {
  id: string;
  displayName: string;
  role: "student" | "teacher" | "staff";
  csrfToken: string;
};
export default function Account({ initialUser }: { initialUser: User | null }) {
  const [user, setUser] = useState(initialUser);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function logout() {
    if (!user) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/auth/logout", {
        method: "POST",
        headers: { "x-csrf-token": user.csrfToken },
      });
      if (!response.ok) throw new Error();
      setUser(null);
    } catch {
      setError("Chưa thể đăng xuất. Vui lòng tải lại trang và thử lại.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      {loading ? <p role="status">Đang xử lý…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {user ? (
        <>
          <h2>{user.displayName}</h2>
          <p>
            Vai trò:{" "}
            {
              { staff: "Cán bộ", teacher: "Giáo viên", student: "Học sinh" }[
                user.role
              ]
            }
          </p>
          <div className="action-group" aria-label="Thao tác tài khoản">
            {user.role !== "student" ? (
              <Link className="primary-button" href="/test-cases">
                Sinh test case
              </Link>
            ) : null}
            <a className="secondary-button" href="/timetable">
              Thời khóa biểu
            </a>
            {user.role === "teacher" ? (
              <a className="primary-button" href="/grades">
                Nhập điểm
              </a>
            ) : null}
            {user.role !== "teacher" ? (
              <a className="source-link" href="/tickets">
                Phiếu tư vấn
              </a>
            ) : null}
            {user.role === "student" ? (
              <>
                <a className="primary-button" href="/my-grades">
                  Bảng điểm của tôi
                </a>
                <a className="source-link" href="/academic">
                  Kiểm tra học vụ
                </a>
              </>
            ) : null}
            {user.role === "staff" ? (
              <>
                <a className="secondary-button" href="/documents">
                  Quản lý tài liệu
                </a>
                <a className="secondary-button" href="/students">
                  Quản lý học sinh và giáo viên
                </a>
              </>
            ) : null}
            <button
              className="secondary-button"
              disabled={loading}
              onClick={logout}
            >
              Đăng xuất
            </button>
          </div>
          <p>
            Đăng xuất kết thúc phiên tại ứng dụng này. Khi đăng nhập lại, bạn có
            thể nhập tài khoản khác.
          </p>
        </>
      ) : !loading ? (
        <>
          <p>Bạn chưa đăng nhập hoặc phiên đã hết hạn.</p>
          <a className="source-link" href="/auth/login">
            Đăng nhập
          </a>
          <p>
            Nếu màn hình đăng nhập vẫn hiện tên tài khoản cũ, chọn “Restart
            login” để nhập tài khoản khác.
          </p>
        </>
      ) : null}
    </>
  );
}
