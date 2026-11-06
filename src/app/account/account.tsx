"use client";

import { useEffect, useState } from "react";

type User = {
  id: string;
  displayName: string;
  role: "student" | "staff";
  csrfToken: string;
};
export default function Account() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/me", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.ok) setUser((await response.json()).data);
        else if (response.status !== 401)
          setError("Chưa thể tải tài khoản. Vui lòng tải lại trang.");
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Chưa thể kết nối. Vui lòng tải lại trang.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);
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
          <p>Vai trò: {user.role === "staff" ? "Cán bộ" : "Học sinh"}</p>
          {user.role === "staff" ? (
            <a className="source-link" href="/documents">
              Quản lý tài liệu
            </a>
          ) : null}
          <button className="source-link" disabled={loading} onClick={logout}>
            Đăng xuất
          </button>
          <p>
            Đăng xuất kết thúc phiên tại ứng dụng này. Phiên đăng nhập tại nhà
            cung cấp có thể vẫn còn.
          </p>
        </>
      ) : !loading ? (
        <>
          <p>Bạn chưa đăng nhập hoặc phiên đã hết hạn.</p>
          <a className="source-link" href="/auth/login">
            Đăng nhập
          </a>
        </>
      ) : null}
    </>
  );
}
