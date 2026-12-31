import Link from "next/link";
import { getRun } from "../../../../server/composition/test-generation.ts";
import { Message, requireAuthor, Shell } from "../shell.tsx";
import RunWorkspace from "./run-workspace.tsx";

export const dynamic = "force-dynamic";

export default async function TestCaseRunPage({
  params,
}: PageProps<"/test-cases/[id]">) {
  const session = await requireAuthor();
  if (session.view) return session.view;
  const { id } = await params;
  let run: Awaited<ReturnType<typeof getRun>>;
  try {
    run = await getRun(session.ctx, id);
  } catch {
    return (
      <Message heading="Không mở được lượt chạy">
        <p>Lượt chạy không tồn tại, đã bị xóa hoặc không phải của bạn.</p>
        <Link className="source-link" href="/test-cases">
          Về danh sách
        </Link>
      </Message>
    );
  }
  return (
    <Shell back="/test-cases" backLabel="Danh sách lượt">
      <RunWorkspace key={run.id} csrf={session.csrf} initialRun={run} />
    </Shell>
  );
}
