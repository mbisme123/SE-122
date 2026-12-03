"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import ReplyPreview, {
  type PendingReplyState,
} from "../../../components/ReplyPreview.tsx";
import {
  TICKET_BODY_MAX_CODE_POINTS,
  TICKET_MAX_SOURCE_REFS,
  type ActionPreviewDto,
  type ReplyDraftDto,
  type SelectablePublicSourceDto,
  type TicketDto,
  type TicketEventAction,
  type TicketListPageDto,
  type TicketStatus,
} from "../../../contracts/tickets.ts";
import {
  isActionPreview,
  isDefiniteNonCommit,
  isTicketDto,
  isTransitionTicket,
} from "./ticket-mutation-response.ts";

const STATUS_LABELS: Record<TicketStatus, string> = {
  draft: "Bản nháp",
  submitted: "Đã gửi",
  answered: "Đã phản hồi",
  closed: "Đã đóng",
};

const EVENT_LABELS: Record<TicketEventAction, string> = {
  draft_created: "Tạo bản nháp",
  draft_updated: "Cập nhật bản nháp",
  submitted: "Học sinh đã gửi phiếu",
  answered: "Cán bộ đã công bố phản hồi",
  closed: "Học sinh đã đóng phiếu",
};

const REPLY_CLIENT_DEADLINE_MS = 8_000;

type StaffStatusFilter = Exclude<TicketStatus, "draft"> | "all";

function generateIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `rep-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const HCM_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const parts = Object.fromEntries(
    HCM_FORMATTER.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}:${parts.second} (GMT+7)`;
}

function countCp(value: string): number {
  return Array.from(value).length;
}

function nextComposerGeneration(previous: number): number {
  return Math.max(Date.now(), previous + 1);
}

export default function StaffTicketQueue({
  initialTickets,
  initialSources,
  csrf,
}: {
  initialTickets: TicketListPageDto;
  initialSources: SelectablePublicSourceDto[];
  csrf: string;
}) {
  const router = useRouter();
  const [pageData, setPageData] = useState(initialTickets);
  const [statusFilter, setStatusFilter] = useState<StaffStatusFilter>("all");
  const [selected, setSelected] = useState<TicketDto | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const [switchingTicket, setSwitchingTicket] = useState(false);
  const [error, setError] = useState("");

  const [sourcesBusy, startSourcesRefresh] = useTransition();
  const [sourcesRefreshed, setSourcesRefreshed] = useState(false);

  // Reply composer state
  const [replyBody, setReplyBody] = useState("");
  const [replySourceIds, setReplySourceIds] = useState<string[]>([]);
  const [activeReplyDraftId, setActiveReplyDraftId] = useState<string | null>(
    null,
  );
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNotice, setAiNotice] = useState("");
  const [aiError, setAiError] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [activePreview, setActivePreview] = useState<ActionPreviewDto | null>(
    null,
  );
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [publishNotice, setPublishNotice] = useState("");
  const [pendingReplies, setPendingReplies] = useState<
    Record<string, PendingReplyState>
  >({});

  const selectedIdRef = useRef<string | null>(null);
  const requestedTicketIdRef = useRef<string | null>(null);
  const selectionGenRef = useRef(0);
  const statusFilterRef = useRef<StaffStatusFilter>("all");
  const pageRef = useRef(initialTickets.pagination.page);
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const composerGenRef = useRef<Record<string, number>>({});
  const aiSeqRef = useRef(0);
  const aiAbortRef = useRef<AbortController | null>(null);
  const previewSeqRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const latestObservedRevisionRef = useRef<Record<string, number>>({});
  const selectedRevisionRef = useRef(0);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);

  const replyBodyCp = countCp(replyBody);
  const activePendingState = selected
    ? (pendingReplies[selected.id] ?? null)
    : null;
  const answeredEvent = selected
    ? (selected.events.find((ev) => ev.action === "answered") ?? null)
    : null;
  const availableSourceIds = new Set(
    initialSources.map((source) => source.documentVersionId),
  );
  const unlistedSourceIds = replySourceIds.filter(
    (id) => !availableSourceIds.has(id),
  );
  const detailActionsBlocked = switchingTicket || detailBusy;
  const composerLocked =
    detailActionsBlocked ||
    aiBusy ||
    publishBusy ||
    Boolean(activePendingState);

  function selectionMatches(ticketId: string, generation: number) {
    return (
      requestedTicketIdRef.current === ticketId &&
      selectedIdRef.current === ticketId &&
      selectionGenRef.current === generation
    );
  }

  function detailMatches(
    ticketId: string,
    generation: number,
    revision: number,
  ) {
    return (
      selectionMatches(ticketId, generation) &&
      latestObservedRevisionRef.current[ticketId] === revision
    );
  }

  function advanceComposer(ticketId: string) {
    const next = nextComposerGeneration(composerGenRef.current[ticketId] ?? 0);
    composerGenRef.current[ticketId] = next;
    return next;
  }

  function invalidateComposerAsyncState(preservePreview = false) {
    if (selectedIdRef.current) advanceComposer(selectedIdRef.current);
    aiSeqRef.current += 1;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    previewSeqRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setAiBusy(false);
    setPreviewBusy(false);
    if (!preservePreview) setActivePreview(null);
    setPreviewError("");
    setPublishError("");
  }

  async function loadPage(
    page = pageRef.current,
    filter = statusFilterRef.current,
  ) {
    pageRef.current = page;
    statusFilterRef.current = filter;
    const seq = ++listSeqRef.current;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;

    setListBusy(true);
    setError("");
    const query = new URLSearchParams({
      page: String(page),
      pageSize: "20",
    });
    if (filter !== "all") query.set("status", filter);

    try {
      const res = await fetch(`/api/tickets?${query.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error();
      const json = (await res.json()) as {
        data?: TicketListPageDto["items"];
        pagination?: TicketListPageDto["pagination"];
      };
      if (!Array.isArray(json?.data) || !json?.pagination) throw new Error();
      if (seq !== listSeqRef.current) return;
      const activeId = selectedIdRef.current;
      const prevObserved = activeId
        ? (latestObservedRevisionRef.current[activeId] ?? 0)
        : 0;
      for (const item of json.data) {
        latestObservedRevisionRef.current[item.id] = Math.max(
          latestObservedRevisionRef.current[item.id] ?? 0,
          item.revision,
        );
      }
      pageRef.current = json.pagination.page;
      setPageData({ items: json.data, pagination: json.pagination });
      if (
        activeId &&
        requestedTicketIdRef.current === activeId &&
        !switchingTicket
      ) {
        const listed = json.data.find((item) => item.id === activeId);
        if (
          listed &&
          listed.revision > Math.max(prevObserved, selectedRevisionRef.current)
        ) {
          void openDetail(activeId);
        }
      }
    } catch {
      if (controller.signal.aborted || seq !== listSeqRef.current) return;
      setError("Chưa thể tải danh sách phiếu được phân công.");
    } finally {
      if (seq === listSeqRef.current) {
        setListBusy(false);
      }
    }
  }

  async function openDetail(id: string) {
    const generation = ++selectionGenRef.current;
    requestedTicketIdRef.current = id;
    const changingTicket = selectedIdRef.current !== id;
    setSwitchingTicket(changingTicket);
    invalidateComposerAsyncState(changingTicket);
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setDetailBusy(true);
    setError("");
    setAiError("");
    setAiNotice("");
    setPublishNotice("");
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(id)}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error();
      const json = (await res.json()) as { data?: unknown };
      if (!isTicketDto(json?.data, id)) throw new Error();
      if (generation !== selectionGenRef.current) return;
      const ticket = json.data;
      if (ticket.revision < (latestObservedRevisionRef.current[id] ?? 0))
        return;
      latestObservedRevisionRef.current[id] = ticket.revision;
      selectedIdRef.current = ticket.id;
      selectedRevisionRef.current = ticket.revision;
      setSelected(ticket);
      if (changingTicket || ticket.status !== "submitted") {
        setReplyBody("");
        setReplySourceIds([]);
        setActiveReplyDraftId(null);
      }
    } catch {
      if (controller.signal.aborted || generation !== selectionGenRef.current)
        return;
      setError("Chưa thể mở chi tiết phiếu.");
    } finally {
      if (generation === selectionGenRef.current) {
        if (changingTicket) setActivePreview(null);
        requestedTicketIdRef.current = selectedIdRef.current;
        setSwitchingTicket(false);
        setDetailBusy(false);
      }
    }
  }

  function refreshSelectableSources() {
    if (sourcesBusy || composerLocked) return;
    if (replySourceIds.length > 0) invalidateComposerAsyncState();
    setSourcesRefreshed(true);
    startSourcesRefresh(() => router.refresh());
  }

  function toggleReplySource(versionId: string) {
    if (composerLocked) return;
    invalidateComposerAsyncState();
    setAiError("");
    setAiNotice("");
    setPublishNotice("");
    setReplySourceIds((prev) => {
      if (prev.includes(versionId)) {
        return prev.filter((id) => id !== versionId);
      }
      if (prev.length >= TICKET_MAX_SOURCE_REFS) return prev;
      return [...prev, versionId];
    });
  }

  async function requestAiReplyDraft() {
    if (
      !selected ||
      selected.status !== "submitted" ||
      composerLocked ||
      previewBusy ||
      sourcesBusy
    ) {
      return;
    }

    const targetTicketId = selected.id;
    const targetRevision = selected.revision;
    const selectionGen = selectionGenRef.current;
    if (!detailMatches(targetTicketId, selectionGen, targetRevision)) return;

    const aiSeq = ++aiSeqRef.current;
    const gen = advanceComposer(targetTicketId);
    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    const isStillCurrent = () =>
      composerGenRef.current[targetTicketId] === gen &&
      detailMatches(targetTicketId, selectionGen, targetRevision);

    setAiBusy(true);
    setAiError("");
    setAiNotice("");
    setPreviewError("");
    setPublishError("");
    setPublishNotice("");
    setActivePreview(null);

    try {
      const payload: Record<string, unknown> = {
        expectedRevision: targetRevision,
        useAi: true,
        sourceRefs: replySourceIds,
        ...(activeReplyDraftId ? { parentDraftId: activeReplyDraftId } : {}),
      };
      if (replyBody.trim().length > 0) {
        payload.body = replyBody;
      }

      const res = await fetch(
        `/api/tickets/${encodeURIComponent(targetTicketId)}/reply-drafts`,
        {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify(payload),
        },
      );
      if (!isStillCurrent()) return;

      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        if (!isStillCurrent()) return;
        const code = errJson?.error?.code ?? "";
        if (code === "AI_DRAFT_BLOCKED") {
          setAiError(
            "Nội dung gợi ý AI bị bộ lọc an toàn chặn. Nội dung bạn đã nhập vẫn được giữ nguyên để bạn tự chỉnh sửa và công bố thủ công.",
          );
        } else if (
          code === "AI_DRAFT_UNAVAILABLE" ||
          code === "TICKET_CAPACITY"
        ) {
          setAiError(
            "Dịch vụ AI gợi ý phản hồi tạm thời không khả dụng. Bạn vẫn có thể tự soạn phản hồi thủ công.",
          );
        } else if (code === "TICKET_BUSY") {
          setAiError("Đang có yêu cầu gợi ý phản hồi khác đang xử lý.");
        } else if (res.status === 409) {
          setAiError(
            "Trạng thái hoặc phiên bản phiếu đã thay đổi (409). Vui lòng mở lại chi tiết phiếu.",
          );
        } else {
          setAiError(
            "Không thể tạo gợi ý phản hồi từ AI với dữ liệu hoặc nguồn hiện tại. Nội dung đã nhập vẫn được giữ nguyên.",
          );
        }
        return;
      }

      const json = (await res.json().catch(() => null)) as {
        data?: ReplyDraftDto;
      } | null;
      if (
        !json?.data ||
        json.data.ticketId !== targetTicketId ||
        json.data.expectedRevision !== targetRevision ||
        typeof json.data.body !== "string" ||
        typeof json.data.insufficientEvidence !== "boolean" ||
        !Array.isArray(json.data.sourceRefs)
      ) {
        throw new Error("INVALID_REPLY_DRAFT_RESPONSE");
      }
      if (!isStillCurrent()) return;

      const draft = json.data;
      if (draft.insufficientEvidence) {
        setAiNotice(
          `AI chưa đủ căn cứ từ tài liệu công khai hiện hành để gợi ý phản hồi (${draft.body}). Bạn có thể tự soạn thủ công hoặc chọn thêm tài liệu.`,
        );
        return;
      }

      if (typeof draft.replyDraftId !== "string")
        throw new Error("MISSING_REPLY_DRAFT_ID");
      const resolvedIds = draft.sourceRefs
        .filter((s) => !s.redacted && s.documentVersionId !== null)
        .map((s) => s.documentVersionId as string);

      advanceComposer(targetTicketId);
      setActiveReplyDraftId(draft.replyDraftId);
      setReplyBody(draft.body);
      if (resolvedIds.length > 0) {
        setReplySourceIds(resolvedIds);
        if (resolvedIds.some((id) => !availableSourceIds.has(id))) {
          startSourcesRefresh(() => router.refresh());
        }
      }
      setAiNotice(
        "Đã điền gợi ý phản hồi từ nguồn công khai. Vui lòng rà soát, chỉnh sửa nếu cần rồi bấm Xem trước phản hồi.",
      );
    } catch {
      if (controller.signal.aborted || !isStillCurrent()) return;
      setAiError(
        "Chưa thể nhận gợi ý phản hồi từ AI. Nội dung bạn đã nhập vẫn được giữ nguyên để soạn thủ công.",
      );
    } finally {
      if (aiSeqRef.current === aiSeq) {
        setAiBusy(false);
      }
    }
  }

  async function requestReplyPreview() {
    if (
      !selected ||
      selected.status !== "submitted" ||
      replyBodyCp < 1 ||
      replyBodyCp > TICKET_BODY_MAX_CODE_POINTS ||
      composerLocked ||
      previewBusy ||
      sourcesBusy
    ) {
      return;
    }

    const targetTicketId = selected.id;
    const targetRevision = selected.revision;
    const selectionGen = selectionGenRef.current;
    if (!detailMatches(targetTicketId, selectionGen, targetRevision)) return;

    const previewSeq = ++previewSeqRef.current;
    const composerGen = advanceComposer(targetTicketId);
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    const isStillCurrent = () =>
      previewSeqRef.current === previewSeq &&
      composerGenRef.current[targetTicketId] === composerGen &&
      detailMatches(targetTicketId, selectionGen, targetRevision);

    setPreviewBusy(true);
    setActivePreview(null);
    setPreviewError("");
    setPublishError("");
    setPublishNotice("");

    try {
      const res = await fetch(
        `/api/tickets/${encodeURIComponent(targetTicketId)}/reply-previews`,
        {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({
            expectedRevision: targetRevision,
            body: replyBody,
            sourceRefs: replySourceIds,
            composerGeneration: composerGen,
            ...(activeReplyDraftId ? { replyDraftId: activeReplyDraftId } : {}),
          }),
        },
      );
      if (!isStillCurrent()) return;

      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        if (!isStillCurrent()) return;
        if (res.status === 409) {
          setPreviewError(
            errJson?.error?.code === "TICKET_BUSY"
              ? "Phiếu đang được xử lý ở yêu cầu khác (409). Vui lòng thử lại."
              : "Phiếu đã thay đổi trên máy chủ (409). Vui lòng mở lại chi tiết phiếu.",
          );
        } else if (res.status === 422) {
          setPreviewError(
            "Nội dung phản hồi hoặc một nguồn tài liệu/phụ thuộc không còn hợp lệ hoặc không còn khả dụng.",
          );
        } else {
          setPreviewError(
            "Chưa thể tạo bản xem trước phản hồi. Vui lòng thử lại.",
          );
        }
        return;
      }

      const json = (await res.json().catch(() => null)) as {
        data?: ActionPreviewDto;
      } | null;
      if (
        !isActionPreview(
          json?.data,
          targetTicketId,
          targetRevision,
          "publish_reply",
        )
      ) {
        throw new Error("INVALID_REPLY_PREVIEW");
      }
      if (!isStillCurrent()) return;
      setActivePreview(json.data);
    } catch {
      if (controller.signal.aborted || !isStillCurrent()) return;
      setPreviewError("Chưa thể tạo bản xem trước phản hồi. Vui lòng thử lại.");
    } finally {
      if (previewSeqRef.current === previewSeq) {
        setPreviewBusy(false);
      }
    }
  }

  async function executePublishReply(intent: PendingReplyState["intent"]) {
    const generation = selectionGenRef.current;
    if (
      !selected ||
      publishBusy ||
      detailActionsBlocked ||
      !detailMatches(intent.ticketId, generation, selected.revision)
    )
      return;
    const selectedRevision = selected.revision;

    function clearPendingReply() {
      setPendingReplies((prev) => {
        if (
          prev[intent.ticketId]?.intent.idempotencyKey !== intent.idempotencyKey
        )
          return prev;
        const next = { ...prev };
        delete next[intent.ticketId];
        return next;
      });
    }

    setPublishBusy(true);
    setPublishError("");
    setPublishNotice("");
    setPendingReplies((prev) => ({
      ...prev,
      [intent.ticketId]: {
        intent,
        uncertain: false,
        error: "",
      },
    }));

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REPLY_CLIENT_DEADLINE_MS);

    let confirmedOutcome = false;
    try {
      const res = await fetch(
        `/api/tickets/${encodeURIComponent(intent.ticketId)}/replies`,
        {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
            "idempotency-key": intent.idempotencyKey,
          },
          body: JSON.stringify({
            expectedRevision: intent.expectedRevision,
            contentHash: intent.contentHash,
            confirmationToken: intent.confirmationToken,
          }),
        },
      );

      const parsedBody = (await res.json().catch(() => null)) as {
        data?: unknown;
        error?: { code?: string };
      } | null;

      if (!res.ok) {
        const code = parsedBody?.error?.code ?? "";
        if (res.status === 409 && code === "TICKET_BUSY") {
          setPendingReplies((prev) => ({
            ...prev,
            [intent.ticketId]: {
              intent,
              uncertain: true,
              error:
                "Phiếu đang được xử lý ở yêu cầu khác (409). Giữ nguyên mã đối chiếu để bạn thử công bố lại hoặc kiểm tra trạng thái.",
            },
          }));
          return;
        }
        if (isDefiniteNonCommit(res.status, code)) {
          confirmedOutcome = true;
          clearPendingReply();

          const message =
            code === "CONFIRMATION_INVALID"
              ? "Mã xác nhận công bố đã hết hạn, bị thu hồi hoặc không còn hợp lệ. Vui lòng tạo bản xem trước mới."
              : code === "TICKET_CONFLICT"
                ? "Phiếu đã thay đổi trạng thái hoặc phiên bản trên máy chủ (409). Vui lòng tải lại chi tiết phiếu."
                : res.status === 422
                  ? "Nguồn trích dẫn hoặc phụ thuộc của phản hồi không còn khả dụng."
                  : "Không thể xác nhận công bố phản hồi. Vui lòng kiểm tra lại.";

          if (detailMatches(intent.ticketId, generation, selectedRevision)) {
            if (code === "CONFIRMATION_INVALID" || code === "TICKET_CONFLICT") {
              setActivePreview(null);
            }
            setPublishError(message);
          }
          return;
        }
        throw new Error(`UNCERTAIN_PUBLISH_HTTP_${res.status}`);
      }

      const answered = parsedBody?.data;
      if (
        res.status !== 201 ||
        !isTransitionTicket(
          answered,
          intent.ticketId,
          "answered",
          intent.expectedRevision,
        )
      ) {
        throw new Error("TRUNCATED_PUBLISH_RESPONSE");
      }

      confirmedOutcome = true;
      const observedRevision =
        latestObservedRevisionRef.current[answered.id] ?? 0;
      latestObservedRevisionRef.current[answered.id] = Math.max(
        observedRevision,
        answered.revision,
      );
      clearPendingReply();

      if (selectionMatches(intent.ticketId, generation)) {
        if (
          answered.revision <= observedRevision ||
          selected.status === "closed"
        ) {
          await openDetail(intent.ticketId);
        } else {
          invalidateComposerAsyncState();
          selectedRevisionRef.current = answered.revision;
          setSelected(answered);
          setReplyBody("");
          setReplySourceIds([]);
          setActiveReplyDraftId(null);
          setAiNotice("");
          setAiError("");
          setPublishNotice(
            `Đã công bố phản hồi chính thức thành công (phiên bản v${answered.revision}).`,
          );
          requestAnimationFrame(() => {
            if (selectionMatches(intent.ticketId, generation))
              detailHeadingRef.current?.focus();
          });
        }
      } else if (
        requestedTicketIdRef.current === intent.ticketId &&
        answered.revision > observedRevision
      ) {
        await openDetail(intent.ticketId);
      }
      await loadPage();
    } catch {
      if (!confirmedOutcome) {
        setPendingReplies((prev) => ({
          ...prev,
          [intent.ticketId]: {
            intent,
            uncertain: true,
            error: timedOut
              ? "Hết thời gian chờ phản hồi từ máy chủ. Nếu thao tác trước đã ghi nhận, bấm Thử công bố lại sẽ trả kết quả đã lưu mà không tạo phản hồi trùng."
              : "Không nhận được phản hồi xác nhận đầy đủ từ máy chủ. Nếu thao tác trước đã ghi nhận, bấm Thử công bố lại sẽ trả kết quả đã lưu mà không tạo phản hồi trùng.",
          },
        }));
      }
    } finally {
      clearTimeout(timeoutId);
      setPublishBusy(false);
    }
  }

  function handleConfirmPublish() {
    if (
      !activePreview ||
      detailActionsBlocked ||
      publishBusy ||
      activePendingState ||
      sourcesBusy ||
      !detailMatches(
        activePreview.ticketId,
        selectionGenRef.current,
        activePreview.revision,
      )
    )
      return;
    void executePublishReply({
      ticketId: activePreview.ticketId,
      expectedRevision: activePreview.revision,
      contentHash: activePreview.contentHash,
      confirmationToken: activePreview.confirmationToken,
      idempotencyKey: generateIdempotencyKey(),
      body: activePreview.body,
      expiresAt: activePreview.expiresAt,
    });
  }

  function handleRetryPendingPublish() {
    if (!activePendingState || publishBusy || detailActionsBlocked) return;
    void executePublishReply(activePendingState.intent);
  }

  function discardAiReplyDraft() {
    if (composerLocked) return;
    invalidateComposerAsyncState();
    setActiveReplyDraftId(null);
    setReplyBody("");
    setReplySourceIds([]);
    setAiNotice("");
    setAiError("");
  }

  const totalPages = Math.max(
    1,
    Math.ceil(
      pageData.pagination.totalItems /
        Math.max(1, pageData.pagination.pageSize),
    ),
  );

  return (
    <div className="ticket-workspace">
      <p className="ticket-banner">
        Vai trò cán bộ chỉ xem được các phiếu đã gửi được phân công trực tiếp.
        Bản nháp riêng tư và lịch sử hỏi đáp của học sinh không xuất hiện tại
        đây; gợi ý AI chỉ dùng nguồn công khai.
      </p>
      {error ? (
        <p role="alert" className="ticket-error">
          {error}
        </p>
      ) : null}

      <div className="ticket-layout">
        <section className="panel" aria-labelledby="staff-queue-heading">
          <div className="section-heading">
            <h2 id="staff-queue-heading">
              Danh sách phiếu đã phân công ({pageData.pagination.totalItems})
            </h2>
            <div className="ticket-actions">
              <label
                htmlFor="staff-status-filter"
                className="ticket-inline-label"
              >
                Trạng thái
                <select
                  id="staff-status-filter"
                  value={statusFilter}
                  onChange={(e) => {
                    const next = e.target.value as StaffStatusFilter;
                    setStatusFilter(next);
                    void loadPage(1, next);
                  }}
                >
                  <option value="all">Tất cả</option>
                  <option value="submitted">Đã gửi</option>
                  <option value="answered">Đã phản hồi</option>
                  <option value="closed">Đã đóng</option>
                </select>
              </label>
              <button
                type="button"
                className="secondary-button"
                disabled={listBusy}
                onClick={() => void loadPage()}
              >
                Tải lại
              </button>
            </div>
          </div>

          {pageData.items.length === 0 ? (
            <p>Hiện chưa có phiếu đã gửi nào được phân công cho bạn.</p>
          ) : (
            <ul className="ticket-list">
              {pageData.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="ticket-item-button"
                    aria-current={selected?.id === item.id ? "true" : undefined}
                    onClick={() => void openDetail(item.id)}
                  >
                    <span className="ticket-item-title">{item.title}</span>
                    <span className="ticket-item-meta">
                      {STATUS_LABELS[item.status]} · v{item.revision} ·{" "}
                      {formatTime(item.updatedAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {totalPages > 1 ? (
            <div className="ticket-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={listBusy || pageData.pagination.page <= 1}
                onClick={() =>
                  void loadPage(pageData.pagination.page - 1, statusFilter)
                }
              >
                Trang trước
              </button>
              <span>
                Trang {pageData.pagination.page} / {totalPages}
              </span>
              <button
                type="button"
                className="secondary-button"
                disabled={listBusy || pageData.pagination.page >= totalPages}
                onClick={() =>
                  void loadPage(pageData.pagination.page + 1, statusFilter)
                }
              >
                Trang sau
              </button>
            </div>
          ) : null}
        </section>

        <section className="panel" aria-labelledby="staff-detail-heading">
          {detailBusy ? <p role="status">Đang tải chi tiết phiếu…</p> : null}
          {!selected ? (
            <>
              <h2
                id="staff-detail-heading"
                ref={detailHeadingRef}
                tabIndex={-1}
              >
                Chi tiết phiếu được phân công
              </h2>
              <p>Chọn một phiếu từ danh sách để xem nội dung hoặc phản hồi.</p>
            </>
          ) : (
            <>
              <h2
                id="staff-detail-heading"
                ref={detailHeadingRef}
                tabIndex={-1}
              >
                {selected.title}
              </h2>
              <p className="ticket-meta-line">
                Trạng thái: <strong>{STATUS_LABELS[selected.status]}</strong> ·
                Phiên bản <strong>v{selected.revision}</strong>
              </p>

              {publishNotice ? (
                <p role="status" className="form-success">
                  {publishNotice}
                </p>
              ) : null}

              {selected.contentRedacted ? (
                <p role="alert" className="ticket-error">
                  {selected.body}
                </p>
              ) : (
                <p className="ticket-body-preview">{selected.body}</p>
              )}

              {selected.sourceRefs.length > 0 ? (
                <div className="ticket-subsection">
                  <h3>Tài liệu đính kèm của học sinh</h3>
                  <ul className="ticket-simple-list">
                    {selected.sourceRefs.map((ref, idx) => (
                      <li key={`${ref.documentVersionId ?? "redacted"}-${idx}`}>
                        {ref.redacted
                          ? ref.documentTitle
                          : ref.version === null
                            ? ref.documentTitle
                            : `${ref.documentTitle} (v${ref.version})`}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {selected.status === "submitted" ? (
                <div className="ticket-subsection">
                  <h3>Soạn phản hồi chính thức</h3>

                  <div className="ticket-form">
                    <div className="ticket-field">
                      <label htmlFor="staff-reply-body">
                        Nội dung phản hồi
                      </label>
                      <textarea
                        id="staff-reply-body"
                        rows={6}
                        value={replyBody}
                        onChange={(e) => {
                          invalidateComposerAsyncState();
                          setAiNotice("");
                          setAiError("");
                          setPublishNotice("");
                          setReplyBody(e.target.value);
                        }}
                        disabled={composerLocked}
                        aria-describedby="staff-reply-body-help"
                        aria-invalid={replyBodyCp > TICKET_BODY_MAX_CODE_POINTS}
                      />
                      <p id="staff-reply-body-help" className="ticket-help">
                        {replyBodyCp} / {TICKET_BODY_MAX_CODE_POINTS} ký tự (văn
                        bản thuần tiếng Việt).
                      </p>
                    </div>

                    <fieldset className="ticket-fieldset">
                      <legend>
                        Tài liệu công khai trích dẫn (tối đa{" "}
                        {TICKET_MAX_SOURCE_REFS} nguồn · đã chọn{" "}
                        {replySourceIds.length} / {TICKET_MAX_SOURCE_REFS})
                      </legend>
                      <div className="ticket-actions">
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={sourcesBusy || composerLocked}
                          onClick={refreshSelectableSources}
                        >
                          {sourcesBusy
                            ? "Đang làm mới tài liệu…"
                            : "Làm mới danh sách tài liệu"}
                        </button>
                      </div>
                      {sourcesRefreshed && !sourcesBusy ? (
                        <p role="status" className="ticket-help">
                          Đã làm mới danh sách tài liệu công khai (
                          {initialSources.length} nguồn).
                        </p>
                      ) : null}
                      {unlistedSourceIds.length > 0 ? (
                        <div className="ticket-subsection">
                          <p role="alert" className="ticket-error">
                            Một số nguồn đã chọn không có trong danh sách tài
                            liệu công khai hiện tại. Bạn có thể bỏ chọn các
                            nguồn này.
                          </p>
                          <ul className="ticket-checkbox-list">
                            {unlistedSourceIds.map((id) => (
                              <li key={id}>
                                <label className="ticket-checkbox-label">
                                  <input
                                    type="checkbox"
                                    checked
                                    disabled={composerLocked}
                                    onChange={() => toggleReplySource(id)}
                                  />
                                  <span>
                                    Nguồn ngoài danh sách hiện tại ({id})
                                  </span>
                                </label>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {initialSources.length === 0 ? (
                        <p className="ticket-help">
                          Chưa có tài liệu công khai đã phát hành nào khả dụng.
                        </p>
                      ) : (
                        <ul className="ticket-checkbox-list">
                          {initialSources.map((src) => {
                            const checked = replySourceIds.includes(
                              src.documentVersionId,
                            );
                            const atMax =
                              !checked &&
                              replySourceIds.length >= TICKET_MAX_SOURCE_REFS;
                            return (
                              <li key={src.documentVersionId}>
                                <label className="ticket-checkbox-label">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={atMax || composerLocked}
                                    onChange={() =>
                                      toggleReplySource(src.documentVersionId)
                                    }
                                  />
                                  <span>
                                    {src.documentTitle} (v{src.version})
                                  </span>
                                </label>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </fieldset>

                    {aiNotice ? (
                      <p role="status" className="ticket-help">
                        {aiNotice}
                      </p>
                    ) : null}
                    {aiError ? (
                      <p role="alert" className="ticket-error">
                        {aiError}
                      </p>
                    ) : null}
                    {previewError ? (
                      <p role="alert" className="ticket-error">
                        {previewError}
                      </p>
                    ) : null}
                    {publishError ? (
                      <p role="alert" className="ticket-error">
                        {publishError}
                      </p>
                    ) : null}

                    <div className="ticket-actions">
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={composerLocked || previewBusy || sourcesBusy}
                        onClick={() => void requestAiReplyDraft()}
                      >
                        {aiBusy
                          ? "Đang nhờ AI gợi ý phản hồi…"
                          : "Nhờ AI gợi ý phản hồi"}
                      </button>
                      {activeReplyDraftId ? (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={composerLocked}
                          onClick={discardAiReplyDraft}
                        >
                          Xóa nháp AI để soạn thủ công
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="primary-button"
                        disabled={
                          replyBodyCp < 1 ||
                          replyBodyCp > TICKET_BODY_MAX_CODE_POINTS ||
                          composerLocked ||
                          previewBusy ||
                          sourcesBusy
                        }
                        onClick={() => void requestReplyPreview()}
                      >
                        {previewBusy
                          ? "Đang tạo bản xem trước…"
                          : "Xem trước phản hồi"}
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              <ReplyPreview
                preview={activePreview}
                pendingState={activePendingState}
                busy={publishBusy}
                blocked={detailActionsBlocked || sourcesBusy}
                formatTime={formatTime}
                onConfirm={handleConfirmPublish}
                onCancel={() => invalidateComposerAsyncState()}
                onRetryPending={handleRetryPendingPublish}
                onCheckStatus={() => void openDetail(selected.id)}
              />

              {answeredEvent ? (
                <div className="ticket-subsection">
                  <h3>Phản hồi chính thức từ cán bộ</h3>
                  <p className="ticket-meta-line">
                    Công bố lúc: {formatTime(answeredEvent.createdAt)} · Phiên
                    bản v{answeredEvent.ticketRevision}
                  </p>
                  {answeredEvent.contentRedacted ? (
                    <p role="alert" className="ticket-error">
                      {answeredEvent.content}
                    </p>
                  ) : (
                    <p className="ticket-body-preview">
                      {answeredEvent.content}
                    </p>
                  )}
                  {answeredEvent.sourceRefs.length > 0 ? (
                    <ul className="ticket-simple-list">
                      {answeredEvent.sourceRefs.map((ref, idx) => (
                        <li
                          key={`ans-src-${ref.documentVersionId ?? "redacted"}-${idx}`}
                        >
                          {ref.redacted
                            ? ref.documentTitle
                            : ref.version === null
                              ? ref.documentTitle
                              : `${ref.documentTitle} (v${ref.version})`}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              <div className="ticket-subsection">
                <h3>Lịch sử chính thức</h3>
                {selected.events.length === 0 ? (
                  <p className="ticket-help">Chưa có sự kiện chính thức nào.</p>
                ) : (
                  <ul className="ticket-simple-list">
                    {selected.events.map((ev) => (
                      <li key={ev.id}>
                        <div>
                          <strong>{EVENT_LABELS[ev.action]}</strong> (
                          {ev.actorRole}) · v{ev.ticketRevision} ·{" "}
                          {formatTime(ev.createdAt)}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
