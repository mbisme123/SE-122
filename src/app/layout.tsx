import type { Metadata } from "next";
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
      <body>{children}</body>
    </html>
  );
}
