import Account from "./account";
import Link from "next/link";
import { cookies } from "next/headers";
import { readAccount, SESSION_COOKIE } from "../../server/next-adapter.ts";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
  const account = await readAccount(token).catch(() => undefined);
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
        {account === undefined ? (
          <p role="alert">
            Chưa thể tải tài khoản. <a href="/account">Thử lại</a>
          </p>
        ) : (
          <Account
            key={account?.data.id ?? "guest"}
            initialUser={account?.data ?? null}
          />
        )}
      </section>
    </main>
  );
}
