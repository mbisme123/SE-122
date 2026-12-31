import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Trợ lý học vụ | DoAn2",
  description:
    "Không gian nghiên cứu trợ lý học vụ dành cho học sinh và cán bộ trường THPT.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="vi">
      <body>
        <a className="skip-link" href="#noi-dung">
          Đến nội dung chính
        </a>
        <header className="site-header">
          <div className="workspace header-content">
            <Link className="wordmark" href="/">
              DoAn2 <span>/ Học vụ THPT</span>
            </Link>
            <nav className="site-navigation" aria-label="Điều hướng">
              <span className="research-label">Bản nghiên cứu</span>
              <a className="source-link" href="/academic">
                Kiểm tra học vụ
              </a>
              <Link className="source-link" href="/test-cases">
                Sinh test case
              </Link>
              <a className="source-link" href="/chat">
                Hỏi đáp
              </a>
              <a className="source-link" href="/tickets">
                Phiếu tư vấn
              </a>
              <a className="source-link" href="/account">
                Tài khoản
              </a>
            </nav>
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}
