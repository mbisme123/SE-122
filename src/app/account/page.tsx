import Account from "./account";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default function AccountPage() {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Tài khoản</h1>
        <p>Môi trường nghiên cứu · Chỉ dùng tài khoản giả lập</p>
      </div>
      <section className="panel" aria-label="Thông tin tài khoản">
        <Account />
      </section>
    </main>
  );
}
