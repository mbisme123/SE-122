import { listRuns } from "../../../server/composition/test-generation.ts";
import { Message, requireAuthor, Shell } from "./shell.tsx";
import TestCasesHome from "./test-cases-home.tsx";

export const dynamic = "force-dynamic";

export default async function TestCasesPage() {
  const session = await requireAuthor();
  if (session.view) return session.view;
  let runs: Awaited<ReturnType<typeof listRuns>>;
  try {
    runs = await listRuns(session.ctx);
  } catch {
    return (
      <Message heading="Chưa thể tải danh sách">
        <p>Vui lòng tải lại trang sau ít phút.</p>
      </Message>
    );
  }
  return (
    <Shell>
      <TestCasesHome csrf={session.csrf} initialRuns={runs} />
    </Shell>
  );
}
