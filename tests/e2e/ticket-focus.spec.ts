import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";

// Late responses must not take over a screen the user is still typing on.
test.use({ actionTimeout: 20_000 });

const STAFF_ISSUER = "https://tickets-e2e-default-staff.invalid";

async function waitHydrated(button: Locator) {
  await expect(button).toBeEnabled();
  await expect
    .poll(() =>
      button.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps$")),
      ),
    )
    .toBe(true);
}

/** Holds matching requests until `release()`; other methods pass through. */
async function holdRequests(page: Page, url: string, method: string) {
  const arrived = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    arrived.resolve();
    await gate.promise;
    await route.continue();
  });
  return {
    arrived: arrived.promise,
    async release() {
      gate.resolve();
    },
  };
}

async function lab(browser: Browser) {
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  await admin.query("SELECT pg_advisory_lock(207619, 10)");
  const now = new Date();
  const sessions: string[] = [];
  const owners: string[] = [];
  const contexts: Awaited<ReturnType<Browser["newContext"]>>[] = [];
  const tag = randomUUID().slice(0, 8);

  async function signIn(
    issuer: string,
    subject: string,
    role: "student" | "staff",
  ) {
    const token = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    const id = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
         VALUES ($1, $2, $3, $4, true, $5)
         ON CONFLICT (issuer, subject) DO UPDATE SET role = EXCLUDED.role, active = true
         RETURNING id`,
        [issuer, subject, `Focus ${role}`, role, now],
      )
    ).rows[0]!.id;
    if (role === "student") owners.push(id);
    sessions.push(hash);
    await admin.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
      [hash, id, now, new Date(now.getTime() + 3_600_000)],
    );
    const context = await browser.newContext();
    contexts.push(context);
    await context.addCookies([
      {
        name: "doan2_session",
        value: token,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    await page.goto("/tickets");
    return page;
  }

  async function ticketId(title: string) {
    return (
      await admin.query<{ id: string }>(
        "SELECT id FROM public.advisory_tickets WHERE title = $1 AND owner_id = ANY($2::uuid[])",
        [title, owners],
      )
    ).rows[0]!.id;
  }

  async function close() {
    for (const context of contexts) await context.close().catch(() => {});
    try {
      await admin.query("BEGIN");
      await admin.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      const ids = (
        await admin.query<{ id: string }>(
          "SELECT id FROM public.advisory_tickets WHERE owner_id = ANY($1::uuid[])",
          [owners],
        )
      ).rows.map((row) => row.id);
      const child = (table: string, column: string, parent: string) =>
        admin.query(
          `DELETE FROM public.${table} WHERE ${column} IN
             (SELECT id FROM public.${parent} WHERE ticket_id = ANY($1::uuid[]))`,
          [ids],
        );
      await child(
        "ticket_reply_draft_provenance",
        "draft_id",
        "ticket_reply_drafts",
      );
      for (const table of [
        "ticket_reply_drafts",
        "ticket_reply_draft_dependencies",
      ])
        await admin.query(
          `DELETE FROM public.${table} WHERE ticket_id = ANY($1::uuid[])`,
          [ids],
        );
      await child(
        "action_confirmation_dependencies",
        "confirmation_id",
        "action_confirmations",
      );
      await child(
        "action_confirmation_sources",
        "confirmation_id",
        "action_confirmations",
      );
      await admin.query(
        "DELETE FROM public.action_confirmations WHERE ticket_id = ANY($1::uuid[])",
        [ids],
      );
      await child("ticket_event_dependencies", "event_id", "ticket_events");
      await child("ticket_event_sources", "event_id", "ticket_events");
      for (const table of [
        "ticket_events",
        "advisory_ticket_sources",
        "advisory_ticket_dependencies",
      ])
        await admin.query(
          `DELETE FROM public.${table} WHERE ticket_id = ANY($1::uuid[])`,
          [ids],
        );
      await admin.query(
        "DELETE FROM public.advisory_tickets WHERE id = ANY($1::uuid[])",
        [ids],
      );
      await admin.query(
        "DELETE FROM public.auth_sessions WHERE token_hash = ANY($1::text[])",
        [sessions],
      );
      await admin.query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [
        owners,
      ]);
      await admin.query("COMMIT");
    } finally {
      await admin.end();
    }
  }

  const issuer = `https://tickets-focus-e2e.invalid/${tag}`;
  return {
    admin,
    tag,
    ticketId,
    close,
    student: () => signIn(issuer, "student", "student"),
    staff: () => signIn(STAFF_ISSUER, "default-staff", "staff"),
  };
}

async function createDraft(page: Page, title: string) {
  const save = page.getByRole("button", { name: "Lưu nháp thủ công" });
  await waitHydrated(save);
  await page.locator("#ticket-create-title").fill(title);
  await page.locator("#ticket-create-body").fill(`Nội dung ${title}`);
  await save.click();
  await expect(page.locator("#ticket-edit-title")).toHaveValue(title);
}

async function typeAtEnd(page: Page, field: Locator, text: string) {
  await field.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

test("a slow draft creation does not discard unsaved edits", async ({
  browser,
}) => {
  const env = await lab(browser);
  try {
    const page = await env.student();
    await createDraft(page, `F-${env.tag}`);
    const held = await holdRequests(page, "**/api/tickets", "POST");
    await page.locator("#ticket-create-title").fill(`G-${env.tag}`);
    await page.locator("#ticket-create-body").fill("Nội dung G");
    await page.getByRole("button", { name: "Lưu nháp thủ công" }).click();
    await held.arrived;

    const body = page.locator("#ticket-edit-body");
    await typeAtEnd(page, body, " đang sửa dở");
    await held.release();

    await expect(
      page.getByRole("button", { name: new RegExp(`G-${env.tag}`) }),
    ).toBeVisible();
    await expect(page.locator("#ticket-edit-title")).toHaveValue(
      `F-${env.tag}`,
    );
    await expect(body).toHaveValue(`Nội dung F-${env.tag} đang sửa dở`);
    await expect(body).toBeFocused();
    await expect(page.getByText(/Đã tạo bản nháp mới/)).toBeVisible();
  } finally {
    await env.close();
  }
});

test("submit, publish and close keep focus where the user is typing", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const env = await lab(browser);
  try {
    const staff = await env.staff();
    const student = await env.student();
    const busy = `Busy-${env.tag}`;
    const idle = `Idle-${env.tag}`;
    const createBody = student.locator("#ticket-create-body");

    // Submit while typing the next ticket, then submit without typing.
    for (const title of [busy, idle]) {
      await createDraft(student, title);
      await student
        .getByRole("button", { name: "Xem trước trước khi gửi" })
        .click();
      const held = await holdRequests(
        student,
        "**/api/tickets/*/submissions",
        "POST",
      );
      await student.getByRole("button", { name: "Xác nhận gửi phiếu" }).click();
      await held.arrived;
      if (title === busy) {
        await createBody.click();
        await student.keyboard.type("phiếu ");
      }
      await held.release();
      await expect(
        student.getByText(/Đã xác nhận gửi phiếu thành công/),
      ).toBeVisible();
      if (title === busy) {
        await student.keyboard.type("mới");
        await expect.soft(createBody).toHaveValue("phiếu mới");
        await expect.soft(createBody).toBeFocused();
      } else {
        await expect
          .soft(student.locator("#ticket-detail-heading"))
          .toBeFocused();
      }
      await student.unroute("**/api/tickets/*/submissions");
    }

    // Publish while the keyboard user has moved to the status filter.
    await staff.reload();
    const filter = staff.locator("#staff-status-filter");
    for (const title of [busy, idle]) {
      await waitHydrated(staff.getByRole("button", { name: "Tải lại" }));
      await staff.getByRole("button", { name: new RegExp(title) }).click();
      await staff.locator("#staff-reply-body").fill(`Phản hồi ${title}`);
      await staff.getByRole("button", { name: "Xem trước phản hồi" }).click();
      const held = await holdRequests(
        staff,
        "**/api/tickets/*/replies",
        "POST",
      );
      await staff
        .getByRole("button", { name: "Xác nhận công bố phản hồi" })
        .click();
      await held.arrived;
      if (title === busy) await filter.focus();
      await held.release();
      await expect(
        staff.getByText(/Đã công bố phản hồi chính thức thành công/),
      ).toBeVisible();
      if (title === busy) await expect.soft(filter).toBeFocused();
      else
        await expect(staff.getByRole("heading", { name: title })).toBeFocused();
      await staff.unroute("**/api/tickets/*/replies");
    }

    // Close while typing the next ticket, then close without typing.
    await student.reload();
    for (const title of [busy, idle]) {
      await waitHydrated(
        student.getByRole("button", { name: "Lưu nháp thủ công" }),
      );
      await student.getByRole("button", { name: new RegExp(title) }).click();
      const held = await holdRequests(
        student,
        "**/api/tickets/*/closures",
        "POST",
      );
      await student.getByRole("button", { name: "Đóng phiếu tư vấn" }).click();
      await held.arrived;
      if (title === busy) {
        await createBody.click();
        await student.keyboard.type("câu ");
      }
      await held.release();
      await expect(
        student.getByText(/Đã đóng phiếu tư vấn thành công/),
      ).toBeVisible();
      if (title === busy) {
        await student.keyboard.type("hỏi");
        await expect.soft(createBody).toHaveValue("câu hỏi");
        await expect.soft(createBody).toBeFocused();
      } else {
        await expect
          .soft(student.locator("#ticket-detail-heading"))
          .toBeFocused();
      }
      await student.unroute("**/api/tickets/*/closures");
    }
  } finally {
    await env.close();
  }
});

/** Lets the test run queued animation frames late, as a loaded phone would. */
async function controlFrames(page: Page) {
  await page.evaluate(() => {
    const scope = window as unknown as { releaseFrames?: () => void };
    const real = window.requestAnimationFrame.bind(window);
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => held.push(callback);
    scope.releaseFrames = () => {
      window.requestAnimationFrame = real;
      for (const callback of held.splice(0)) callback(performance.now());
    };
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { releaseFrames: () => void }).releaseFrames(),
    );
}

async function staleDraft(env: Awaited<ReturnType<typeof lab>>) {
  const page = await env.student();
  const title = `C-${env.tag}`;
  await createDraft(page, title);
  const id = await env.ticketId(title);
  // A second tab saves the same draft, so the first one holds a stale revision.
  const other = await page.context().newPage();
  await other.goto("/tickets");
  let revisions = 0;
  const bumpRevision = async () => {
    await waitHydrated(
      other.getByRole("button", { name: "Lưu nháp thủ công" }),
    );
    await other.getByRole("button", { name: new RegExp(title) }).click();
    const otherSave = other.getByRole("button", { name: /^Lưu chỉnh sửa/ });
    await expect(otherSave).toBeEnabled();
    await other
      .locator("#ticket-edit-body")
      .fill(`Bản của tab khác ${++revisions}`);
    await otherSave.click();
    await expect(other.getByText(/Đã lưu chỉnh sửa/)).toBeVisible();
    await page.bringToFront();
  };
  const body = page.locator("#ticket-edit-body");
  const editTitle = page.locator("#ticket-edit-title");
  const save = page.getByRole("button", { name: /^Lưu chỉnh sửa/ });
  const conflict = page.getByRole("alert").filter({
    hasText: "Máy chủ đang ở phiên bản",
  });
  return { page, title, id, bumpRevision, body, editTitle, save, conflict };
}

test("keeping local edits after a conflict never redirects typing", async ({
  browser,
}) => {
  const env = await lab(browser);
  try {
    const { page, title, bumpRevision, body, editTitle, save, conflict } =
      await staleDraft(env);
    const keep = page.getByRole("button", { name: /^Giữ nội dung đang sửa/ });
    // Nobody is typing: the conflict box takes focus.
    await typeAtEnd(page, body, " một");
    await bumpRevision();
    await save.click();
    await expect(conflict).toBeFocused();

    // Keep local edits, then go straight back to the body.
    const releaseFrames = await controlFrames(page);
    await keep.click();
    await body.click();
    await releaseFrames();
    await page.keyboard.type(" hai");
    await expect(editTitle).toHaveValue(title);
    await expect(body).toHaveValue(/ hai/);
    await expect(body).toBeFocused();
  } finally {
    await env.close();
  }
});

test("a conflict that arrives mid-typing is shown without taking focus", async ({
  browser,
}) => {
  const env = await lab(browser);
  try {
    const { page, id, bumpRevision, body, save, conflict } =
      await staleDraft(env);
    // The conflict arrives while the user has already resumed typing.
    await typeAtEnd(page, body, " một");
    await bumpRevision();
    const held = await holdRequests(page, `**/api/tickets/${id}`, "GET");
    await save.click();
    await held.arrived;
    // The draft is locked while saving, so the user is writing the next one.
    const next = page.locator("#ticket-create-body");
    await next.click();
    await page.keyboard.type("ba");
    const releaseFrames = await controlFrames(page);
    await held.release();
    await expect(conflict).toBeVisible();
    await releaseFrames();
    await page.keyboard.type("bốn");
    await expect(next).toHaveValue("babốn");
    await expect(next).toBeFocused();
  } finally {
    await env.close();
  }
});

test("a slow draft creation does not swap the draft under the cursor", async ({
  browser,
}) => {
  const env = await lab(browser);
  try {
    const page = await env.student();
    await createDraft(page, `F-${env.tag}`);
    const held = await holdRequests(page, "**/api/tickets", "POST");
    await page.locator("#ticket-create-title").fill(`G-${env.tag}`);
    await page.locator("#ticket-create-body").fill("Nội dung G");
    await page.getByRole("button", { name: "Lưu nháp thủ công" }).click();
    await held.arrived;

    const body = page.locator("#ticket-edit-body");
    await body.click();
    await page.keyboard.press("ControlOrMeta+End");
    await held.release();
    await expect(
      page.getByRole("button", { name: new RegExp(`G-${env.tag}`) }),
    ).toBeVisible();
    await page.keyboard.type(" them cho F");

    await expect(page.locator("#ticket-edit-title")).toHaveValue(
      `F-${env.tag}`,
    );
    await expect(body).toHaveValue(`Nội dung F-${env.tag} them cho F`);
    await expect(
      page.getByText("Đã tạo bản nháp mới trong danh sách.", { exact: true }),
    ).toBeVisible();
  } finally {
    await env.close();
  }
});

/** Presses Enter on `button` and answers the confirmation it raises, if any. */
async function pressAndAnswer(
  page: Page,
  button: Locator,
  answer: "accept" | "dismiss",
) {
  let message = "";
  page.once("dialog", async (dialog) => {
    message = dialog.message();
    await dialog[answer]();
  });
  await button.press("Enter");
  return () => message;
}

test("leaving a draft with unsaved edits asks first", async ({ browser }) => {
  const env = await lab(browser);
  try {
    const page = await env.student();
    await createDraft(page, `H-${env.tag}`);
    await createDraft(page, `F-${env.tag}`);
    const title = page.locator("#ticket-edit-title");
    const body = page.locator("#ticket-edit-body");
    const edited = `Nội dung F-${env.tag} đang sửa dở`;
    await typeAtEnd(page, body, " đang sửa dở");

    // Changing the filter leaves the editor alone.
    await page.locator("#ticket-status-filter").selectOption("submitted");
    await expect(body).toHaveValue(edited);
    await page.locator("#ticket-status-filter").selectOption("all");

    // Staying keeps the text and the keyboard position.
    for (const name of [`H-${env.tag}`, `F-${env.tag}`]) {
      const item = page.getByRole("button", { name: new RegExp(name) });
      const asked = await pressAndAnswer(page, item, "dismiss");
      await expect.poll(asked).toMatch(/chưa lưu/);
      await expect(item).toBeFocused();
      await expect(title).toHaveValue(`F-${env.tag}`);
      await expect(body).toHaveValue(edited);
    }

    // Reloading after an unconfirmed save asks too.
    await page.route("**/api/tickets/*", (route) =>
      route.request().method() === "PATCH" ? route.abort() : route.fallback(),
    );
    await page.getByRole("button", { name: /Lưu chỉnh sửa/ }).click();
    const reload = page.getByRole("button", { name: "Tải lại chi tiết phiếu" });

    // Saving is locked now, so the text must still be copyable by mouse and
    // keyboard, and the question must not tell the user to save it.
    const spare = page.locator("#ticket-create-body");
    await body.click({ clickCount: 3 });
    await page.keyboard.press("ControlOrMeta+c");
    await spare.click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect.soft(spare).toHaveValue(edited);
    await spare.fill("");
    await title.focus();
    await page.keyboard.press("Tab");
    await expect.soft(body).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+c");
    await spare.click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect.soft(spare).toHaveValue(edited);
    await page.keyboard.press("Tab");
    await body.click();
    await page.keyboard.type("x");
    await expect(body).toHaveValue(edited);

    const asked = await pressAndAnswer(page, reload, "dismiss");
    await expect.poll(asked).toMatch(/sao chép/);
    expect.soft(asked()).not.toMatch(/lưu bản nháp/);
    await expect(body).toHaveValue(edited);

    // Discarding opens the other ticket.
    await pressAndAnswer(
      page,
      page.getByRole("button", { name: new RegExp(`H-${env.tag}`) }),
      "accept",
    );
    await expect(title).toHaveValue(`H-${env.tag}`);
  } finally {
    await env.close();
  }
});

test("a new draft hidden by the status filter says how to find it", async ({
  browser,
}) => {
  const env = await lab(browser);
  try {
    const page = await env.student();
    const filter = page.locator("#ticket-status-filter");
    await waitHydrated(page.getByRole("button", { name: "Lưu nháp thủ công" }));
    await filter.selectOption("submitted");
    await createDraft(page, `F-${env.tag}`);
    await typeAtEnd(page, page.locator("#ticket-edit-body"), " dở");
    await page.locator("#ticket-create-title").fill(`G-${env.tag}`);
    await page.locator("#ticket-create-body").fill("Nội dung G");
    await page.getByRole("button", { name: "Lưu nháp thủ công" }).click();

    await expect(page.getByText(/chuyển bộ lọc trạng thái/i)).toBeVisible();
    await expect(filter).toHaveValue("submitted");
  } finally {
    await env.close();
  }
});
