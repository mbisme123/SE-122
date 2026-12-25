"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useFocusClaim } from "./use-focus-claim";
import SubmissionPreview from "../../../components/SubmissionPreview.tsx";
import type {
  ConversationDto,
  ConversationPageDto,
  ConversationSummaryDto,
} from "../../../contracts/chat.ts";
import {
  TICKET_BODY_MAX_CODE_POINTS,
  TICKET_MAX_SELECTED_MESSAGES,
  TICKET_MAX_SOURCE_REFS,
  TICKET_TITLE_MAX_CODE_POINTS,
  type ActionPreviewDto,
  type SelectablePublicSourceDto,
  type TicketDraftMode,
  type TicketDto,
  type TicketEventAction,
  type TicketListPageDto,
  type TicketSourceRefDto,
  type TicketStatus,
} from "../../../contracts/tickets.ts";
import {
  clearPendingClosure,
  markClosureUncertain,
  startPendingClosure,
  type PendingClosureState,
} from "./ticket-closure-state.ts";
import {
  isActionPreview,
  isDefiniteNonCommit,
  isTicketDto,
  isTransitionTicket,
} from "./ticket-mutation-response.ts";
import {
  clearPendingSubmission,
  createSubmissionIntent,
  markSubmissionUncertain,
  startPendingSubmission,
  type PendingSubmissionState,
} from "./ticket-submission-state.ts";

type PickerSourceItem = {
  documentVersionId: string;
  documentTitle: string;
  version: number | null;
};

const STATUS_LABELS: Record<TicketStatus, string> = {
  draft: "Bản nháp (chưa gửi)",
  submitted: "Đã gửi",
  answered: "Đã phản hồi",
  closed: "Đã đóng",
};

const DRAFT_MODE_LABELS: Record<TicketDraftMode, string> = {
  manual: "Soạn thủ công",
  ai_assisted: "Có gợi ý AI",
};

const EVENT_LABELS: Record<TicketEventAction, string> = {
  draft_created: "Tạo bản nháp",
  draft_updated: "Cập nhật bản nháp",
  submitted: "Đã gửi phiếu tới cán bộ",
  answered: "Cán bộ đã công bố phản hồi",
  closed: "Đã đóng phiếu tư vấn",
};

const CONFIRMED_CLIENT_ERROR_STATUSES = new Set([
  400, 401, 403, 404, 409, 422, 429,
]);
const SUBMISSION_CLIENT_DEADLINE_MS = 8_000;

function generateIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `sub-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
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

function formatPickerSourceLabel(src: PickerSourceItem): string {
  return src.version === null
    ? src.documentTitle
    : `${src.documentTitle} (v${src.version})`;
}

export default function TicketWorkspace({
  initialTickets,
  initialConversations,
  initialSources,
  csrf,
}: {
  initialTickets: TicketListPageDto;
  initialConversations: ConversationPageDto;
  initialSources: SelectablePublicSourceDto[];
  csrf: string;
}) {
  const [ticketPage, setTicketPage] =
    useState<TicketListPageDto>(initialTickets);
  const [statusFilter, setStatusFilter] = useState<TicketStatus | "all">("all");
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState("");
  const [selectedTicket, setSelectedTicket] = useState<TicketDto | null>(null);

  // Create form state
  const [titleInput, setTitleInput] = useState("");
  const [bodyInput, setBodyInput] = useState("");
  const [conversations, setConversations] = useState<ConversationSummaryDto[]>(
    initialConversations.items,
  );
  const [convCursor, setConvCursor] = useState<string | null>(
    initialConversations.nextCursor,
  );
  const [activeConversation, setActiveConversation] =
    useState<ConversationDto | null>(null);
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [knownSources, setKnownSources] =
    useState<PickerSourceItem[]>(initialSources);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);

  const [createBusy, setCreateBusy] = useState(false);
  const [createStatus, setCreateStatus] = useState("");
  const [createError, setCreateError] = useState("");
  const [createUncertain, setCreateUncertain] = useState(false);

  // Detail & edit state
  const [detailBusy, setDetailBusy] = useState(false);
  const [switchingTicket, setSwitchingTicket] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editSourceIds, setEditSourceIds] = useState<string[]>([]);
  const [editSourcesChanged, setEditSourcesChanged] = useState(false);
  const [editNotice, setEditNotice] = useState("");
  const [editError, setEditError] = useState("");
  const [editUncertain, setEditUncertain] = useState(false);
  const [conflictLatest, setConflictLatest] = useState<TicketDto | null>(null);

  // T10 submission preview & confirmation state
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [activePreview, setActivePreview] = useState<ActionPreviewDto | null>(
    null,
  );
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [pendingSubmissions, setPendingSubmissions] = useState<
    Record<string, PendingSubmissionState>
  >({});

  // T11 student closure state
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState("");
  const [closeNotice, setCloseNotice] = useState("");
  const [pendingClosures, setPendingClosures] = useState<
    Record<string, PendingClosureState>
  >({});

  const selectedTicketIdRef = useRef<string | null>(null);
  const requestedTicketIdRef = useRef<string | null>(null);
  const selectionGenRef = useRef(0);
  const statusFilterRef = useRef<TicketStatus | "all">("all");
  const pageRef = useRef(initialTickets.pagination.page);
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const previewSeqRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const latestObservedRevisionRef = useRef<Record<string, number>>({});
  const statusBannerRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<HTMLDivElement>(null);
  const editorTitleRef = useRef<HTMLInputElement>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const unsavedDraftRef = useRef(false);
  const editFormRef = useRef<HTMLFormElement>(null);
  const claimFocus = useFocusClaim();

  const titleCp = countCp(titleInput);
  const bodyCp = countCp(bodyInput);
  const editTitleCp = countCp(editTitle);
  const editBodyCp = countCp(editBody);

  const savedSourceIds = selectedTicket
    ? selectedTicket.sourceRefs
        .filter((s) => !s.redacted && s.documentVersionId !== null)
        .map((s) => s.documentVersionId as string)
    : [];
  const hasUnsavedDraftChanges = selectedTicket
    ? editTitle !== selectedTicket.title ||
      editBody !== selectedTicket.body ||
      editSourceIds.length !== savedSourceIds.length ||
      editSourceIds.some((id, idx) => id !== savedSourceIds[idx])
    : false;
  // Read by async handlers, which only see the values from when they started.
  useLayoutEffect(() => {
    unsavedDraftRef.current =
      selectedTicket?.status === "draft" && hasUnsavedDraftChanges;
  });
  const activePendingState = selectedTicket
    ? (pendingSubmissions[selectedTicket.id] ?? null)
    : null;
  const activePendingClosure = selectedTicket
    ? (pendingClosures[selectedTicket.id] ?? null)
    : null;
  const answeredEvent = selectedTicket
    ? (selectedTicket.events.find((ev) => ev.action === "answered") ?? null)
    : null;
  const detailActionsBlocked = switchingTicket || detailBusy;

  function selectionMatches(ticketId: string, generation: number) {
    return (
      requestedTicketIdRef.current === ticketId &&
      selectedTicketIdRef.current === ticketId &&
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

  function invalidatePreviewState() {
    previewSeqRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setPreviewBusy(false);
    setPreviewError("");
    setActivePreview(null);
    setSubmitError("");
  }

  function setSelectedTicketSynced(ticket: TicketDto) {
    selectedTicketIdRef.current = ticket.id;
    requestedTicketIdRef.current = ticket.id;
    latestObservedRevisionRef.current[ticket.id] = Math.max(
      ticket.revision,
      latestObservedRevisionRef.current[ticket.id] ?? 0,
    );
    setSelectedTicket(ticket);
  }

  function mergePickerSources(incoming: PickerSourceItem[]) {
    if (incoming.length === 0) return;
    setKnownSources((prev) => {
      const byId = new Map<string, PickerSourceItem>();
      for (const item of prev) {
        byId.set(item.documentVersionId, item);
      }
      let changed = false;
      for (const item of incoming) {
        const existing = byId.get(item.documentVersionId);
        if (!existing) {
          byId.set(item.documentVersionId, item);
          changed = true;
        } else if (existing.version === null && item.version !== null) {
          byId.set(item.documentVersionId, item);
          changed = true;
        }
      }
      return changed ? Array.from(byId.values()) : prev;
    });
  }

  function mergeTicketRefsIntoPicker(refs: readonly TicketSourceRefDto[]) {
    const readable: PickerSourceItem[] = [];
    for (const ref of refs) {
      if (!ref.redacted && ref.documentVersionId !== null) {
        readable.push({
          documentVersionId: ref.documentVersionId,
          documentTitle: ref.documentTitle,
          version: ref.version,
        });
      }
    }
    mergePickerSources(readable);
  }

  async function refreshTicketList(
    page = pageRef.current,
    filter = statusFilterRef.current,
    options?: { throwOnError?: boolean },
  ): Promise<boolean> {
    pageRef.current = page;
    statusFilterRef.current = filter;
    const seq = ++listSeqRef.current;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;

    setListBusy(true);
    setListError("");
    const query = new URLSearchParams({
      page: String(page),
      pageSize: String(ticketPage.pagination.pageSize || 20),
    });
    if (filter !== "all") query.set("status", filter);

    try {
      const res = await fetch(`/api/tickets?${query.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP_${res.status}`);
      const json = (await res.json()) as {
        data?: TicketListPageDto["items"];
        pagination?: TicketListPageDto["pagination"];
      };
      if (!Array.isArray(json?.data) || !json?.pagination) {
        throw new Error("INVALID_LIST_RESPONSE");
      }
      if (seq !== listSeqRef.current) return false;
      for (const item of json.data) {
        latestObservedRevisionRef.current[item.id] = Math.max(
          latestObservedRevisionRef.current[item.id] ?? 0,
          item.revision,
        );
      }
      pageRef.current = json.pagination.page;
      setTicketPage({ items: json.data, pagination: json.pagination });
      return true;
    } catch (error) {
      if (controller.signal.aborted || seq !== listSeqRef.current) {
        if (options?.throwOnError && !controller.signal.aborted) throw error;
        return false;
      }
      setListError("Chưa thể tải danh sách phiếu. Vui lòng thử lại.");
      if (options?.throwOnError) throw error;
      return false;
    } finally {
      if (seq === listSeqRef.current) {
        setListBusy(false);
      }
    }
  }

  async function openTicketDetail(ticketId: string) {
    const generation = ++selectionGenRef.current;
    requestedTicketIdRef.current = ticketId;
    setSwitchingTicket(selectedTicketIdRef.current !== ticketId);
    invalidatePreviewState();
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setDetailBusy(true);
    setDetailError("");
    setEditError("");
    setEditNotice("");
    setCloseError("");
    setCloseNotice("");
    setConflictLatest(null);
    setEditUncertain(false);
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(ticketId)}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP_${res.status}`);
      const json = (await res.json()) as { data?: unknown };
      if (!isTicketDto(json?.data, ticketId))
        throw new Error("INVALID_DETAIL_RESPONSE");
      if (generation !== selectionGenRef.current) return;
      const ticket = json.data;
      if (ticket.revision < (latestObservedRevisionRef.current[ticketId] ?? 0))
        return;
      if (ticket.status !== "draft") {
        setPendingSubmissions((prev) =>
          clearPendingSubmission(prev, ticket.id),
        );
      }
      mergeTicketRefsIntoPicker(ticket.sourceRefs);
      setSelectedTicketSynced(ticket);
      setEditTitle(ticket.title);
      setEditBody(ticket.body);
      setEditSourcesChanged(false);
      setEditSourceIds(
        ticket.sourceRefs
          .filter((s) => !s.redacted && s.documentVersionId !== null)
          .map((s) => s.documentVersionId as string),
      );
    } catch {
      if (controller.signal.aborted || generation !== selectionGenRef.current)
        return;
      setDetailError("Chưa thể tải chi tiết phiếu. Vui lòng thử lại.");
    } finally {
      if (generation === selectionGenRef.current) {
        requestedTicketIdRef.current = selectedTicketIdRef.current;
        setSwitchingTicket(false);
        setDetailBusy(false);
      }
    }
  }

  /** For buttons that replace the editor with what the server has. */
  function openTicketFromUser(ticketId: string) {
    // After an unconfirmed save the editor is locked, so "save first" is no use.
    const question = editUncertain
      ? "Tải lại hoặc mở phiếu khác sẽ bỏ phần chưa chắc đã được lưu. Hãy sao chép nội dung trước nếu cần. Chọn Hủy để ở lại."
      : "Bỏ thay đổi chưa lưu để mở phiếu? Chọn Hủy để ở lại và lưu bản nháp.";
    if (unsavedDraftRef.current && !window.confirm(question)) return;
    void openTicketDetail(ticketId);
  }

  async function loadMoreConversations() {
    if (!convCursor) return;
    setCreateError("");
    try {
      const res = await fetch(
        `/api/conversations?cursor=${encodeURIComponent(convCursor)}`,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error();
      const json = (await res.json()) as { data: ConversationPageDto };
      setConversations((prev) => [...prev, ...json.data.items]);
      setConvCursor(json.data.nextCursor);
    } catch {
      setCreateError("Chưa thể tải thêm danh sách hội thoại.");
    }
  }

  async function selectConversation(convId: string) {
    setCreateError("");
    try {
      const res = await fetch(
        `/api/conversations/${encodeURIComponent(convId)}`,
        { cache: "no-store" },
      );
      if (!res.ok) throw new Error();
      const json = (await res.json()) as { data: ConversationDto };
      setActiveConversation(json.data);

      const extra: PickerSourceItem[] = [];
      for (const msg of json.data.messages) {
        if (msg.redacted) continue;
        for (const cit of msg.citations) {
          extra.push({
            documentVersionId: cit.documentVersionId,
            documentTitle: cit.documentTitle,
            version: null,
          });
        }
      }
      mergePickerSources(extra);
    } catch {
      setCreateError("Chưa thể tải nội dung hội thoại đã chọn.");
    }
  }

  function toggleMessageSelection(msgId: string) {
    setSelectedMessageIds((prev) => {
      if (prev.includes(msgId)) return prev.filter((id) => id !== msgId);
      if (prev.length >= TICKET_MAX_SELECTED_MESSAGES) return prev;
      return [...prev, msgId];
    });
  }

  function toggleCreateSource(versionId: string) {
    setSelectedSourceIds((prev) => {
      if (prev.includes(versionId))
        return prev.filter((id) => id !== versionId);
      if (prev.length >= TICKET_MAX_SOURCE_REFS) return prev;
      return [...prev, versionId];
    });
  }

  function toggleEditSource(versionId: string) {
    invalidatePreviewState();
    setEditSourcesChanged(true);
    setEditSourceIds((prev) => {
      if (prev.includes(versionId))
        return prev.filter((id) => id !== versionId);
      if (prev.length >= TICKET_MAX_SOURCE_REFS) return prev;
      return [...prev, versionId];
    });
  }

  async function submitCreate(useAi: boolean) {
    if (createBusy || createUncertain) return;
    setCreateError("");
    setCreateStatus("");

    if (!useAi) {
      if (titleCp < 1 || titleCp > TICKET_TITLE_MAX_CODE_POINTS) {
        setCreateError(
          `Tiêu đề phải có từ 1 đến ${TICKET_TITLE_MAX_CODE_POINTS} ký tự.`,
        );
        return;
      }
      if (bodyCp < 1 || bodyCp > TICKET_BODY_MAX_CODE_POINTS) {
        setCreateError(
          `Nội dung phải có từ 1 đến ${TICKET_BODY_MAX_CODE_POINTS} ký tự.`,
        );
        return;
      }
    } else if (
      titleCp === 0 &&
      bodyCp === 0 &&
      selectedMessageIds.length === 0
    ) {
      setCreateError(
        "Cần nhập gợi ý tiêu đề/nội dung hoặc chọn ít nhất một lượt hội thoại khi dùng AI.",
      );
      return;
    }

    const generation = selectionGenRef.current;
    const moveFocus = claimFocus();
    setCreateBusy(true);
    setCreateStatus(
      useAi
        ? "Đang nhờ AI soạn bản nháp riêng tư…"
        : "Đang lưu bản nháp phiếu…",
    );

    const payload: Record<string, unknown> = {
      useAi,
      sourceRefs: selectedSourceIds,
    };
    if (titleInput.trim().length > 0) payload.title = titleInput;
    if (bodyInput.trim().length > 0) payload.body = bodyInput;
    if (useAi && selectedMessageIds.length > 0) {
      payload.selectedMessageIds = selectedMessageIds;
    }

    let confirmedOutcome = false;
    let openedCreatedDraft = false;
    try {
      const res = await fetch("/api/tickets", {
        method: "POST",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        const code = errJson?.error?.code;
        // This provider error occurs before the database write. Other 5xx
        // responses may arrive after a successful commit.
        if (res.status >= 500 && code !== "AI_DRAFT_UNAVAILABLE") {
          throw new Error(`UNCERTAIN_HTTP_${res.status}`);
        }
        if (
          typeof code === "string" ||
          CONFIRMED_CLIENT_ERROR_STATUSES.has(res.status)
        ) {
          confirmedOutcome = true;
        } else {
          throw new Error(`UNCERTAIN_HTTP_${res.status}`);
        }
        if (code === "AI_DRAFT_BLOCKED") {
          setCreateError(
            "Nội dung gợi ý AI bị bộ lọc an toàn chặn. Bạn có thể giữ nội dung đã nhập và bấm Lưu nháp thủ công.",
          );
        } else if (
          code === "AI_DRAFT_UNAVAILABLE" ||
          code === "TICKET_CAPACITY"
        ) {
          setCreateError(
            "Dịch vụ AI soạn nháp tạm thời không khả dụng. Bạn vẫn có thể điền biểu mẫu và bấm Lưu nháp thủ công.",
          );
        } else if (code === "TICKET_BUSY") {
          setCreateError("Đang có một yêu cầu tạo nháp khác đang xử lý.");
        } else {
          setCreateError(
            "Dữ liệu nháp hoặc tài liệu/lượt chat đã chọn không hợp lệ.",
          );
        }
        setCreateStatus("");
        return;
      }

      const json = (await res.json()) as { data?: TicketDto };
      if (!json?.data?.id) {
        throw new Error("TRUNCATED_CREATE_RESPONSE");
      }
      confirmedOutcome = true;
      const created = json.data;
      mergeTicketRefsIntoPicker(created.sourceRefs);

      setTitleInput("");
      setBodyInput("");
      setSelectedMessageIds([]);
      setSelectedSourceIds([]);

      const filter = statusFilterRef.current;
      const createdNotice =
        filter === "all" || filter === "draft"
          ? "Đã tạo bản nháp mới trong danh sách."
          : "Đã tạo bản nháp mới. Hãy chuyển bộ lọc trạng thái sang “Bản nháp” hoặc “Tất cả” để thấy phiếu.";
      // Swapping the editor would drop unsaved text, or send the next
      // keystrokes into the new draft.
      if (unsavedDraftRef.current) {
        setCreateStatus(
          `${createdNotice} Phần đang sửa chưa lưu nên vẫn được giữ mở.`,
        );
      } else if (
        selectionGenRef.current === generation &&
        requestedTicketIdRef.current === selectedTicketIdRef.current &&
        !editFormRef.current?.contains(document.activeElement)
      ) {
        invalidatePreviewState();
        selectionGenRef.current += 1;
        detailAbortRef.current?.abort();
        setDetailBusy(false);
        setSelectedTicketSynced(created);
        setEditTitle(created.title);
        setEditBody(created.body);
        setEditSourcesChanged(false);
        setEditSourceIds(
          created.sourceRefs
            .filter((s) => !s.redacted && s.documentVersionId !== null)
            .map((s) => s.documentVersionId as string),
        );
        setDetailError("");
        setConflictLatest(null);
        setEditUncertain(false);
        setCreateStatus(
          "Đã tạo bản nháp (trạng thái draft). Chỉ mình bạn xem được cho tới khi xác nhận gửi.",
        );
        openedCreatedDraft = true;
        moveFocus(editorTitleRef);
      } else {
        setCreateStatus(createdNotice);
      }

      await refreshTicketList(1);
    } catch {
      if (!confirmedOutcome) {
        setCreateUncertain(true);
        setCreateStatus("");
        setCreateError(
          "Chưa xác định được yêu cầu lưu phiếu đã hoàn tất hay chưa. Hãy tải lại danh sách phiếu trước khi thử lại.",
        );
      }
    } finally {
      setCreateBusy(false);
      if (!openedCreatedDraft) moveFocus(statusBannerRef);
    }
  }

  async function saveEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTicket || detailActionsBlocked || editBusy || editUncertain)
      return;
    const editingId = selectedTicket.id;
    const expectedRevision = selectedTicket.revision;
    const generation = selectionGenRef.current;
    const isStillActiveEditor = () =>
      detailMatches(editingId, generation, expectedRevision);
    if (!isStillActiveEditor()) return;
    invalidatePreviewState();
    setEditError("");
    setEditNotice("");

    if (editTitleCp < 1 || editTitleCp > TICKET_TITLE_MAX_CODE_POINTS) {
      setEditError(
        `Tiêu đề phải có từ 1 đến ${TICKET_TITLE_MAX_CODE_POINTS} ký tự.`,
      );
      return;
    }
    if (editBodyCp < 1 || editBodyCp > TICKET_BODY_MAX_CODE_POINTS) {
      setEditError(
        `Nội dung phải có từ 1 đến ${TICKET_BODY_MAX_CODE_POINTS} ký tự.`,
      );
      return;
    }

    const moveFocus = claimFocus();
    setEditBusy(true);
    let confirmedOutcome = false;

    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(editingId)}`, {
        method: "PATCH",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          expectedRevision,
          title: editTitle,
          body: editBody,
          ...(editSourcesChanged ? { sourceRefs: editSourceIds } : {}),
        }),
      });

      if (res.status === 409) {
        confirmedOutcome = true;
        if (!isStillActiveEditor()) return;
        setEditError(
          "Phiếu đã thay đổi trên máy chủ (xung đột phiên bản 409). Nội dung bạn đang sửa vẫn được giữ nguyên bên dưới.",
        );
        const latestRes = await fetch(
          `/api/tickets/${encodeURIComponent(editingId)}`,
          { cache: "no-store" },
        ).catch(() => null);
        if (latestRes?.ok) {
          const latestJson = (await latestRes.json().catch(() => null)) as {
            data?: TicketDto;
          } | null;
          if (latestJson?.data?.id && isStillActiveEditor()) {
            mergeTicketRefsIntoPicker(latestJson.data.sourceRefs);
            setConflictLatest(latestJson.data);
            void refreshTicketList();
            moveFocus(conflictRef);
          }
        }
        return;
      }

      if (!res.ok) {
        if (res.status >= 500) {
          throw new Error(`UNCERTAIN_HTTP_${res.status}`);
        }
        const errJson = (await res.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        if (
          typeof errJson?.error?.code === "string" ||
          CONFIRMED_CLIENT_ERROR_STATUSES.has(res.status)
        ) {
          confirmedOutcome = true;
        } else {
          throw new Error(`UNCERTAIN_HTTP_${res.status}`);
        }
        if (isStillActiveEditor()) {
          setEditError(
            "Không thể lưu chỉnh sửa. Kiểm tra lại dữ liệu hoặc nguồn.",
          );
        }
        return;
      }

      const json = (await res.json()) as { data?: TicketDto };
      if (!json?.data?.id) {
        throw new Error("TRUNCATED_PATCH_RESPONSE");
      }
      confirmedOutcome = true;
      const updated = json.data;
      mergeTicketRefsIntoPicker(updated.sourceRefs);

      if (isStillActiveEditor()) {
        setSelectedTicketSynced(updated);
        setEditTitle(updated.title);
        setEditBody(updated.body);
        setEditSourcesChanged(false);
        setEditSourceIds(
          updated.sourceRefs
            .filter((s) => !s.redacted && s.documentVersionId !== null)
            .map((s) => s.documentVersionId as string),
        );
        setConflictLatest(null);
        setEditNotice(`Đã lưu chỉnh sửa (phiên bản v${updated.revision}).`);
      }

      await refreshTicketList();
    } catch {
      if (!confirmedOutcome && isStillActiveEditor()) {
        setEditUncertain(true);
        setEditError(
          "Chưa xác định được kết quả lưu chỉnh sửa. Vui lòng tải lại chi tiết phiếu trước khi lưu tiếp.",
        );
      }
    } finally {
      setEditBusy(false);
    }
  }

  function restoreFocusAfterConflict(target: TicketDto) {
    claimFocus()(
      target.status === "draft" && !target.contentRedacted
        ? editorTitleRef
        : detailHeadingRef,
    );
  }

  function applyConflictReloadFromServer() {
    if (!conflictLatest) return;
    invalidatePreviewState();
    const latest = conflictLatest;
    mergeTicketRefsIntoPicker(latest.sourceRefs);
    setSelectedTicketSynced(latest);
    setEditTitle(latest.title);
    setEditBody(latest.body);
    setEditSourcesChanged(false);
    setEditSourceIds(
      latest.sourceRefs
        .filter((s) => !s.redacted && s.documentVersionId !== null)
        .map((s) => s.documentVersionId as string),
    );
    setConflictLatest(null);
    setEditError("");
    setEditNotice(`Đã tải bản máy chủ (v${latest.revision}).`);
    restoreFocusAfterConflict(latest);
  }

  function applyConflictKeepLocalEdits() {
    if (!conflictLatest) return;
    invalidatePreviewState();
    const latest = conflictLatest;
    mergeTicketRefsIntoPicker(latest.sourceRefs);
    setSelectedTicketSynced(latest);
    setConflictLatest(null);
    setEditError("");
    setEditNotice(
      `Đã cập nhật mốc phiên bản lên v${latest.revision} và giữ nguyên nội dung bạn đang sửa. Bấm Lưu chỉnh sửa để xác nhận ghi.`,
    );
    restoreFocusAfterConflict(latest);
  }

  async function requestSubmissionPreview() {
    if (
      !selectedTicket ||
      detailActionsBlocked ||
      selectedTicket.status !== "draft" ||
      selectedTicket.contentRedacted ||
      hasUnsavedDraftChanges ||
      editBusy ||
      editUncertain ||
      previewBusy ||
      submitBusy ||
      Boolean(activePendingState)
    ) {
      return;
    }

    const targetTicketId = selectedTicket.id;
    const targetRevision = selectedTicket.revision;
    const generation = selectionGenRef.current;
    if (!detailMatches(targetTicketId, generation, targetRevision)) return;

    const previewSeq = ++previewSeqRef.current;
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    const isCurrentPreviewContext = () =>
      previewSeqRef.current === previewSeq &&
      detailMatches(targetTicketId, generation, targetRevision);

    setPreviewBusy(true);
    setPreviewError("");
    setSubmitError("");
    setEditNotice("");
    setEditError("");

    try {
      const res = await fetch(
        `/api/tickets/${encodeURIComponent(targetTicketId)}/submission-previews`,
        {
          method: "POST",
          cache: "no-store",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({ expectedRevision: targetRevision }),
        },
      );
      if (!isCurrentPreviewContext()) return;

      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as {
          error?: { code?: string };
        } | null;
        if (!isCurrentPreviewContext()) return;
        const code = errJson?.error?.code ?? "";
        if (code === "DEFAULT_STAFF_UNAVAILABLE") {
          setPreviewError(
            "Hiện chưa có cán bộ phụ trách mặc định đang hoạt động để nhận phiếu. Bản nháp của bạn vẫn được giữ nguyên.",
          );
        } else if (res.status === 409) {
          setPreviewError(
            "Phiếu đã thay đổi trên máy chủ trước khi tạo bản xem trước. Vui lòng tải lại chi tiết phiếu.",
          );
        } else if (res.status === 422) {
          setPreviewError(
            "Một nguồn đính kèm hoặc phụ thuộc không còn khả dụng. Vui lòng kiểm tra lại nguồn của bản nháp.",
          );
        } else {
          setPreviewError(
            "Chưa thể tạo bản xem trước gửi phiếu. Vui lòng thử lại.",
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
          "submit_ticket",
        )
      ) {
        throw new Error("INVALID_PREVIEW_RESPONSE");
      }
      if (!isCurrentPreviewContext()) return;
      setActivePreview(json.data);
    } catch {
      if (controller.signal.aborted || !isCurrentPreviewContext()) return;
      setPreviewError(
        "Chưa thể tạo bản xem trước gửi phiếu. Vui lòng thử lại.",
      );
    } finally {
      if (previewSeqRef.current === previewSeq) {
        setPreviewBusy(false);
      }
    }
  }

  async function executeSubmission(intent: PendingSubmissionState["intent"]) {
    const generation = selectionGenRef.current;
    if (
      submitBusy ||
      detailActionsBlocked ||
      !detailMatches(intent.ticketId, generation, intent.expectedRevision)
    )
      return;
    const moveFocus = claimFocus();
    setSubmitBusy(true);
    setSubmitError("");
    setPendingSubmissions((prev) => startPendingSubmission(prev, intent));

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SUBMISSION_CLIENT_DEADLINE_MS);

    let confirmedOutcome = false;
    try {
      const res = await fetch(
        `/api/tickets/${encodeURIComponent(intent.ticketId)}/submissions`,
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

      const rawText = await res.text();
      let parsedBody: {
        data?: TicketDto;
        error?: { code?: string };
      } | null = null;
      try {
        parsedBody = JSON.parse(rawText) as {
          data?: TicketDto;
          error?: { code?: string };
        };
      } catch {
        parsedBody = null;
      }

      if (!res.ok) {
        const code = parsedBody?.error?.code ?? "";
        if (res.status === 409 && code === "TICKET_BUSY") {
          setPendingSubmissions((prev) =>
            markSubmissionUncertain(
              prev,
              intent,
              "Phiếu đang được xử lý ở một yêu cầu khác (409). Giữ nguyên mã đối chiếu để bạn thử gửi lại hoặc kiểm tra trạng thái phiếu.",
            ),
          );
          return;
        }
        if (
          isDefiniteNonCommit(res.status, code) ||
          (res.status === 503 && code === "DEFAULT_STAFF_UNAVAILABLE")
        ) {
          confirmedOutcome = true;
          setPendingSubmissions((prev) =>
            clearPendingSubmission(prev, intent.ticketId),
          );

          const message =
            code === "CONFIRMATION_INVALID"
              ? "Mã xác nhận đã hết hạn, bị thu hồi hoặc không còn hợp lệ. Vui lòng tạo bản xem trước mới."
              : code === "DEFAULT_STAFF_UNAVAILABLE"
                ? "Hiện chưa có cán bộ phụ trách mặc định đang hoạt động. Bản nháp vẫn được giữ nguyên."
                : code === "TICKET_CONFLICT"
                  ? "Nội dung hoặc phiên bản phiếu đã thay đổi (409). Vui lòng tải lại chi tiết và xem trước lại."
                  : res.status === 422
                    ? "Nguồn đính kèm không còn khả dụng hoặc dữ liệu gửi không hợp lệ."
                    : "Không thể xác nhận gửi phiếu. Vui lòng kiểm tra lại và thử lại.";

          if (
            detailMatches(intent.ticketId, generation, intent.expectedRevision)
          ) {
            if (code === "CONFIRMATION_INVALID" || code === "TICKET_CONFLICT") {
              setActivePreview(null);
            }
            setSubmitError(message);
          }
          return;
        }
        throw new Error(`UNCERTAIN_SUBMIT_HTTP_${res.status}`);
      }

      const submitted = parsedBody?.data;
      if (
        res.status !== 201 ||
        !isTransitionTicket(
          submitted,
          intent.ticketId,
          "submitted",
          intent.expectedRevision,
        )
      ) {
        throw new Error("TRUNCATED_SUBMIT_RESPONSE");
      }

      confirmedOutcome = true;
      const observedRevision =
        latestObservedRevisionRef.current[submitted.id] ?? 0;
      latestObservedRevisionRef.current[submitted.id] = Math.max(
        observedRevision,
        submitted.revision,
      );
      setPendingSubmissions((prev) =>
        clearPendingSubmission(prev, intent.ticketId),
      );
      mergeTicketRefsIntoPicker(submitted.sourceRefs);

      if (
        selectionMatches(intent.ticketId, generation) &&
        submitted.revision >= observedRevision
      ) {
        invalidatePreviewState();
        setSelectedTicketSynced(submitted);
        setEditTitle(submitted.title);
        setEditBody(submitted.body);
        setEditSourcesChanged(false);
        setEditSourceIds(
          submitted.sourceRefs
            .filter((s) => !s.redacted && s.documentVersionId !== null)
            .map((s) => s.documentVersionId as string),
        );
        setConflictLatest(null);
        setEditNotice(
          `Đã xác nhận gửi phiếu thành công (phiên bản v${submitted.revision}).`,
        );
        moveFocus(detailHeadingRef);
      } else if (
        requestedTicketIdRef.current === intent.ticketId &&
        submitted.revision > observedRevision
      ) {
        await openTicketDetail(intent.ticketId);
      }
      await refreshTicketList();
    } catch {
      if (!confirmedOutcome) {
        setPendingSubmissions((prev) =>
          markSubmissionUncertain(
            prev,
            intent,
            timedOut
              ? "Hết thời gian chờ phản hồi từ máy chủ. Nếu thao tác trước đã ghi nhận, bấm Thử gửi lại sẽ trả kết quả đã lưu mà không gửi trùng."
              : "Không nhận được phản hồi xác nhận đầy đủ từ máy chủ. Nếu thao tác trước đã ghi nhận, bấm Thử gửi lại sẽ trả kết quả đã lưu mà không gửi trùng.",
          ),
        );
      }
    } finally {
      clearTimeout(timeoutId);
      setSubmitBusy(false);
    }
  }

  function handleConfirmPreview() {
    if (
      !activePreview ||
      detailActionsBlocked ||
      submitBusy ||
      activePendingState
    )
      return;
    void executeSubmission(
      createSubmissionIntent(activePreview, generateIdempotencyKey()),
    );
  }

  function handleRetryPendingSubmission() {
    if (!activePendingState || detailActionsBlocked || submitBusy) return;
    void executeSubmission(activePendingState.intent);
  }

  async function executeClosure(intent: {
    ticketId: string;
    expectedRevision: number;
    idempotencyKey: string;
  }) {
    const generation = selectionGenRef.current;
    if (
      !selectedTicket ||
      closeBusy ||
      detailActionsBlocked ||
      !detailMatches(intent.ticketId, generation, selectedTicket.revision)
    )
      return;
    const selectedRevision = selectedTicket.revision;

    function clearPending() {
      setPendingClosures((prev) =>
        clearPendingClosure(prev, intent.ticketId, intent.idempotencyKey),
      );
    }

    const moveFocus = claimFocus();
    setCloseBusy(true);
    setCloseError("");
    setCloseNotice("");
    setPendingClosures((prev) => startPendingClosure(prev, intent));

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SUBMISSION_CLIENT_DEADLINE_MS);

    let confirmedOutcome = false;
    try {
      const res = await fetch(
        `/api/tickets/${encodeURIComponent(intent.ticketId)}/closures`,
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
          setPendingClosures((prev) =>
            markClosureUncertain(
              prev,
              intent,
              "Phiếu đang được xử lý ở yêu cầu khác (409). Giữ nguyên khóa đối chiếu để bạn thử đóng lại hoặc kiểm tra trạng thái.",
            ),
          );
          return;
        }
        if (isDefiniteNonCommit(res.status, code)) {
          confirmedOutcome = true;
          clearPending();
          if (detailMatches(intent.ticketId, generation, selectedRevision)) {
            setCloseError(
              code === "TICKET_CONFLICT"
                ? "Phiếu đã thay đổi trạng thái hoặc phiên bản trên máy chủ (409). Vui lòng tải lại chi tiết phiếu."
                : "Không thể đóng phiếu tư vấn. Vui lòng thử lại.",
            );
          }
          return;
        }
        throw new Error(`UNCERTAIN_CLOSE_HTTP_${res.status}`);
      }

      const closed = parsedBody?.data;
      if (
        res.status !== 201 ||
        !isTransitionTicket(
          closed,
          intent.ticketId,
          "closed",
          intent.expectedRevision,
        )
      ) {
        throw new Error("TRUNCATED_CLOSE_RESPONSE");
      }

      confirmedOutcome = true;
      const observedRevision =
        latestObservedRevisionRef.current[closed.id] ?? 0;
      latestObservedRevisionRef.current[closed.id] = Math.max(
        observedRevision,
        closed.revision,
      );
      clearPending();
      mergeTicketRefsIntoPicker(closed.sourceRefs);

      if (selectionMatches(intent.ticketId, generation)) {
        if (closed.revision < observedRevision) {
          await openTicketDetail(intent.ticketId);
        } else {
          setSelectedTicketSynced(closed);
          setCloseNotice(
            `Đã đóng phiếu tư vấn thành công (phiên bản v${closed.revision}).`,
          );
          moveFocus(detailHeadingRef);
        }
      } else if (
        requestedTicketIdRef.current === intent.ticketId &&
        closed.revision > observedRevision
      ) {
        await openTicketDetail(intent.ticketId);
      }
      await refreshTicketList();
    } catch {
      if (!confirmedOutcome) {
        setPendingClosures((prev) =>
          markClosureUncertain(
            prev,
            intent,
            timedOut
              ? "Hết thời gian chờ phản hồi từ máy chủ. Nếu thao tác trước đã ghi nhận, bấm Thử đóng phiếu lại sẽ trả kết quả đã lưu mà không tạo sự kiện trùng."
              : "Không nhận được phản hồi xác nhận đầy đủ từ máy chủ. Nếu thao tác trước đã ghi nhận, bấm Thử đóng phiếu lại sẽ trả kết quả đã lưu mà không tạo sự kiện trùng.",
          ),
        );
      }
    } finally {
      clearTimeout(timeoutId);
      setCloseBusy(false);
    }
  }

  function handleCloseTicket() {
    if (
      !selectedTicket ||
      selectedTicket.status !== "answered" ||
      detailActionsBlocked ||
      closeBusy ||
      activePendingClosure
    ) {
      return;
    }
    void executeClosure({
      ticketId: selectedTicket.id,
      expectedRevision: selectedTicket.revision,
      idempotencyKey: generateIdempotencyKey(),
    });
  }

  function handleRetryPendingClosure() {
    if (!activePendingClosure || detailActionsBlocked || closeBusy) return;
    void executeClosure({
      ticketId: activePendingClosure.ticketId,
      expectedRevision: activePendingClosure.expectedRevision,
      idempotencyKey: activePendingClosure.idempotencyKey,
    });
  }

  const totalPages = Math.max(
    1,
    Math.ceil(
      ticketPage.pagination.totalItems /
        Math.max(1, ticketPage.pagination.pageSize),
    ),
  );

  return (
    <div className="ticket-workspace">
      <p className="ticket-banner">
        Bản nháp phiếu luôn ở chế độ riêng tư (draft) cho tới khi bạn xem trước
        và xác nhận gửi. Hệ thống chỉ dùng các lượt hội thoại và tài liệu công
        khai bạn chủ động chọn; không tự động đính kèm toàn bộ lịch sử chat hoặc
        hồ sơ học vụ.
      </p>

      <div
        ref={statusBannerRef}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className="ticket-status-region"
      >
        {createStatus}
      </div>

      <section className="panel" aria-labelledby="ticket-create-heading">
        <h2 id="ticket-create-heading">Soạn bản nháp phiếu mới</h2>

        <div className="ticket-form">
          <div className="ticket-field">
            <label htmlFor="ticket-create-title">Tiêu đề phiếu</label>
            <input
              id="ticket-create-title"
              type="text"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              disabled={createBusy || createUncertain}
              aria-describedby="ticket-create-title-help"
              aria-invalid={titleCp > TICKET_TITLE_MAX_CODE_POINTS}
            />
            <p id="ticket-create-title-help" className="ticket-help">
              {titleCp} / {TICKET_TITLE_MAX_CODE_POINTS} ký tự (khi soạn thủ
              công bắt buộc nhập).
            </p>
          </div>

          <div className="ticket-field">
            <label htmlFor="ticket-create-body">Nội dung / tình huống</label>
            <textarea
              id="ticket-create-body"
              rows={5}
              value={bodyInput}
              onChange={(e) => setBodyInput(e.target.value)}
              disabled={createBusy || createUncertain}
              aria-describedby="ticket-create-body-help"
              aria-invalid={bodyCp > TICKET_BODY_MAX_CODE_POINTS}
            />
            <p id="ticket-create-body-help" className="ticket-help">
              {bodyCp} / {TICKET_BODY_MAX_CODE_POINTS} ký tự.
            </p>
          </div>

          <fieldset className="ticket-fieldset">
            <legend>
              Chọn lượt hội thoại để AI tham khảo (tối đa{" "}
              {TICKET_MAX_SELECTED_MESSAGES} lượt · đã chọn{" "}
              {selectedMessageIds.length} / {TICKET_MAX_SELECTED_MESSAGES})
            </legend>
            {conversations.length === 0 ? (
              <p className="ticket-help">
                Bạn chưa có hội thoại nào. Bạn vẫn có thể soạn phiếu thủ công
                hoặc nhờ AI từ gợi ý tiêu đề/nội dung.
              </p>
            ) : (
              <>
                <div className="ticket-conv-picker">
                  {conversations.map((conv) => (
                    <button
                      key={conv.id}
                      type="button"
                      className="secondary-button"
                      aria-pressed={activeConversation?.id === conv.id}
                      onClick={() => selectConversation(conv.id)}
                    >
                      {conv.title}
                    </button>
                  ))}
                  {convCursor ? (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={loadMoreConversations}
                    >
                      Tải thêm hội thoại
                    </button>
                  ) : null}
                </div>
                {activeConversation ? (
                  <ul className="ticket-checkbox-list">
                    {activeConversation.messages.map((msg) => {
                      const disabled =
                        msg.redacted ||
                        msg.status === "blocked" ||
                        msg.status === "error";
                      const checked = selectedMessageIds.includes(msg.id);
                      const atMax =
                        !checked &&
                        selectedMessageIds.length >=
                          TICKET_MAX_SELECTED_MESSAGES;
                      return (
                        <li key={msg.id}>
                          <label className="ticket-checkbox-label">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled || atMax || createBusy}
                              onChange={() => toggleMessageSelection(msg.id)}
                            />
                            <span>
                              <strong>
                                {msg.role === "user" ? "Bạn" : "Trợ lý"}
                              </strong>
                              {disabled
                                ? " (Không thể chọn vì nguồn đã ẩn hoặc bị chặn/lỗi)"
                                : ""}
                              : {msg.content}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </>
            )}
          </fieldset>

          <fieldset className="ticket-fieldset">
            <legend>
              Tài liệu công khai đính kèm (tối đa {TICKET_MAX_SOURCE_REFS} nguồn
              · đã chọn {selectedSourceIds.length} / {TICKET_MAX_SOURCE_REFS})
            </legend>
            {knownSources.length === 0 ? (
              <p className="ticket-help">
                Chưa có tài liệu công khai đã phát hành nào khả dụng để đính
                kèm.
              </p>
            ) : (
              <ul className="ticket-checkbox-list">
                {knownSources.map((src) => {
                  const checked = selectedSourceIds.includes(
                    src.documentVersionId,
                  );
                  const atMax =
                    !checked &&
                    selectedSourceIds.length >= TICKET_MAX_SOURCE_REFS;
                  return (
                    <li key={src.documentVersionId}>
                      <label className="ticket-checkbox-label">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={atMax || createBusy}
                          onChange={() =>
                            toggleCreateSource(src.documentVersionId)
                          }
                        />
                        <span>{formatPickerSourceLabel(src)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          {createError ? (
            <p role="alert" className="ticket-error">
              {createError}
            </p>
          ) : null}

          <div className="ticket-actions">
            <button
              type="button"
              className="primary-button"
              disabled={createBusy || createUncertain}
              onClick={() => submitCreate(false)}
            >
              Lưu nháp thủ công
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={createBusy || createUncertain}
              onClick={() => submitCreate(true)}
            >
              Tạo nháp với gợi ý AI
            </button>
            {createUncertain ? (
              <button
                type="button"
                className="secondary-button"
                disabled={listBusy}
                onClick={async () => {
                  setStatusFilter("all");
                  try {
                    const reconciled = await refreshTicketList(1, "all", {
                      throwOnError: true,
                    });
                    if (!reconciled) {
                      setCreateError(
                        "Yêu cầu tải lại danh sách để đối chiếu đã bị gián đoạn. Vui lòng bấm tải lại danh sách phiếu trước khi lưu tiếp.",
                      );
                      return;
                    }
                    setCreateUncertain(false);
                    setCreateError("");
                    setCreateStatus("Đã tải lại danh sách phiếu mới nhất.");
                  } catch {
                    setCreateError(
                      "Chưa thể tải lại danh sách phiếu để đối chiếu. Vui lòng thử lại.",
                    );
                  }
                }}
              >
                Tải lại danh sách phiếu
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <div className="ticket-layout">
        <section className="panel" aria-labelledby="ticket-list-heading">
          <div className="section-heading">
            <h2 id="ticket-list-heading">
              Danh sách phiếu ({ticketPage.pagination.totalItems})
            </h2>
            <label
              htmlFor="ticket-status-filter"
              className="ticket-inline-label"
            >
              Trạng thái
              <select
                id="ticket-status-filter"
                value={statusFilter}
                onChange={(e) => {
                  const next = e.target.value as TicketStatus | "all";
                  setStatusFilter(next);
                  void refreshTicketList(1, next);
                }}
              >
                <option value="all">Tất cả</option>
                <option value="draft">Bản nháp</option>
                <option value="submitted">Đã gửi</option>
                <option value="answered">Đã phản hồi</option>
                <option value="closed">Đã đóng</option>
              </select>
            </label>
          </div>

          {listBusy ? <p role="status">Đang tải danh sách phiếu…</p> : null}
          {listError ? (
            <div role="alert" className="ticket-error">
              <p>{listError}</p>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void refreshTicketList()}
              >
                Thử tải lại danh sách
              </button>
            </div>
          ) : null}

          {ticketPage.items.length === 0 ? (
            <p>Chưa có phiếu nào.</p>
          ) : (
            <ul className="ticket-list">
              {ticketPage.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="ticket-item-button"
                    aria-current={
                      selectedTicket?.id === item.id ? "true" : undefined
                    }
                    onClick={() => openTicketFromUser(item.id)}
                  >
                    <span className="ticket-item-title">{item.title}</span>
                    <span className="ticket-item-meta">
                      {STATUS_LABELS[item.status]} ·{" "}
                      {DRAFT_MODE_LABELS[item.draftMode]} · v{item.revision} ·{" "}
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
                disabled={listBusy || ticketPage.pagination.page <= 1}
                onClick={() =>
                  void refreshTicketList(
                    ticketPage.pagination.page - 1,
                    statusFilter,
                  )
                }
              >
                Trang trước
              </button>
              <span>
                Trang {ticketPage.pagination.page} / {totalPages}
              </span>
              <button
                type="button"
                className="secondary-button"
                disabled={listBusy || ticketPage.pagination.page >= totalPages}
                onClick={() =>
                  void refreshTicketList(
                    ticketPage.pagination.page + 1,
                    statusFilter,
                  )
                }
              >
                Trang sau
              </button>
            </div>
          ) : null}
        </section>

        <section className="panel" aria-labelledby="ticket-detail-heading">
          <h2 id="ticket-detail-heading" ref={detailHeadingRef} tabIndex={-1}>
            Chi tiết & chỉnh sửa bản nháp
          </h2>
          {detailBusy ? <p role="status">Đang tải chi tiết phiếu…</p> : null}
          {detailError ? (
            <p role="alert" className="ticket-error">
              {detailError}
            </p>
          ) : null}
          {!selectedTicket ? (
            <p>Chọn một phiếu từ danh sách để xem hoặc chỉnh sửa.</p>
          ) : (
            <>
              <p className="ticket-meta-line">
                Trạng thái:{" "}
                <strong>{STATUS_LABELS[selectedTicket.status]}</strong> · Phiên
                bản hiện tại: <strong>v{selectedTicket.revision}</strong> ·{" "}
                {DRAFT_MODE_LABELS[selectedTicket.draftMode]}
              </p>

              {selectedTicket.contentRedacted ? (
                <p role="alert" className="ticket-error">
                  {selectedTicket.body}
                </p>
              ) : null}

              {conflictLatest ? (
                <div
                  ref={conflictRef}
                  tabIndex={-1}
                  role="alert"
                  className="ticket-conflict-box"
                >
                  <p>
                    Máy chủ đang ở phiên bản{" "}
                    <strong>v{conflictLatest.revision}</strong> (tiêu đề: “
                    {conflictLatest.title}”).
                  </p>
                  <div className="ticket-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={applyConflictReloadFromServer}
                    >
                      Tải bản mới từ máy chủ (bỏ thay đổi cục bộ)
                    </button>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={applyConflictKeepLocalEdits}
                    >
                      Giữ nội dung đang sửa để áp dụng lên phiên bản mới
                    </button>
                  </div>
                </div>
              ) : null}

              {editNotice ? (
                <p role="status" className="ticket-help">
                  {editNotice}
                </p>
              ) : null}

              {selectedTicket.status === "draft" &&
              !selectedTicket.contentRedacted ? (
                <form
                  ref={editFormRef}
                  className="ticket-form"
                  onSubmit={saveEdit}
                >
                  <div className="ticket-field">
                    <label htmlFor="ticket-edit-title">Tiêu đề bản nháp</label>
                    <input
                      ref={editorTitleRef}
                      id="ticket-edit-title"
                      type="text"
                      value={editTitle}
                      onChange={(e) => {
                        invalidatePreviewState();
                        setEditTitle(e.target.value);
                      }}
                      disabled={
                        detailActionsBlocked ||
                        editBusy ||
                        submitBusy ||
                        Boolean(activePendingState)
                      }
                      readOnly={editUncertain}
                      aria-describedby="ticket-edit-title-help"
                      aria-invalid={editTitleCp > TICKET_TITLE_MAX_CODE_POINTS}
                    />
                    <p id="ticket-edit-title-help" className="ticket-help">
                      {editTitleCp} / {TICKET_TITLE_MAX_CODE_POINTS} ký tự.
                    </p>
                  </div>

                  <div className="ticket-field">
                    <label htmlFor="ticket-edit-body">Nội dung bản nháp</label>
                    <textarea
                      id="ticket-edit-body"
                      rows={6}
                      value={editBody}
                      onChange={(e) => {
                        invalidatePreviewState();
                        setEditBody(e.target.value);
                      }}
                      disabled={
                        detailActionsBlocked ||
                        editBusy ||
                        submitBusy ||
                        Boolean(activePendingState)
                      }
                      readOnly={editUncertain}
                      aria-describedby="ticket-edit-body-help"
                      aria-invalid={editBodyCp > TICKET_BODY_MAX_CODE_POINTS}
                    />
                    <p id="ticket-edit-body-help" className="ticket-help">
                      {editBodyCp} / {TICKET_BODY_MAX_CODE_POINTS} ký tự.
                    </p>
                  </div>

                  {knownSources.length > 0 ? (
                    <fieldset className="ticket-fieldset">
                      <legend>
                        Nguồn đính kèm ({editSourceIds.length} /{" "}
                        {TICKET_MAX_SOURCE_REFS})
                      </legend>
                      <ul className="ticket-checkbox-list">
                        {knownSources.map((src) => {
                          const checked = editSourceIds.includes(
                            src.documentVersionId,
                          );
                          const atMax =
                            !checked &&
                            editSourceIds.length >= TICKET_MAX_SOURCE_REFS;
                          return (
                            <li key={src.documentVersionId}>
                              <label className="ticket-checkbox-label">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={
                                    atMax ||
                                    detailActionsBlocked ||
                                    editBusy ||
                                    editUncertain ||
                                    submitBusy ||
                                    Boolean(activePendingState)
                                  }
                                  onChange={() =>
                                    toggleEditSource(src.documentVersionId)
                                  }
                                />
                                <span>{formatPickerSourceLabel(src)}</span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </fieldset>
                  ) : null}

                  {editError ? (
                    <p role="alert" className="ticket-error">
                      {editError}
                    </p>
                  ) : null}

                  <div className="ticket-actions">
                    <button
                      type="submit"
                      className="primary-button"
                      disabled={
                        detailActionsBlocked ||
                        editBusy ||
                        editUncertain ||
                        submitBusy ||
                        Boolean(activePendingState)
                      }
                    >
                      Lưu chỉnh sửa (v{selectedTicket.revision})
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={
                        detailActionsBlocked ||
                        hasUnsavedDraftChanges ||
                        editBusy ||
                        editUncertain ||
                        previewBusy ||
                        submitBusy ||
                        Boolean(activePendingState)
                      }
                      onClick={() => void requestSubmissionPreview()}
                    >
                      {previewBusy
                        ? "Đang tạo bản xem trước…"
                        : "Xem trước trước khi gửi"}
                    </button>
                    {editUncertain ? (
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => openTicketFromUser(selectedTicket.id)}
                      >
                        Tải lại chi tiết phiếu
                      </button>
                    ) : null}
                  </div>
                  {hasUnsavedDraftChanges ? (
                    <p className="ticket-help">
                      Bạn có thay đổi cục bộ chưa lưu; hãy bấm “Lưu chỉnh sửa”
                      trước khi xem trước gửi phiếu.
                    </p>
                  ) : null}
                  {previewError ? (
                    <p role="alert" className="ticket-error">
                      {previewError}
                    </p>
                  ) : null}
                </form>
              ) : !selectedTicket.contentRedacted ? (
                <>
                  <h3>{selectedTicket.title}</h3>
                  <p className="ticket-body-preview">{selectedTicket.body}</p>
                </>
              ) : null}

              {submitError ? (
                <p role="alert" className="ticket-error">
                  {submitError}
                </p>
              ) : null}

              <SubmissionPreview
                preview={activePreview}
                pendingState={activePendingState}
                busy={submitBusy}
                blocked={detailActionsBlocked}
                formatTime={formatTime}
                onConfirm={handleConfirmPreview}
                onCancel={() => invalidatePreviewState()}
                onRetryPending={handleRetryPendingSubmission}
                onCheckStatus={() => void openTicketDetail(selectedTicket.id)}
              />

              <div className="ticket-subsection">
                <h3>Tài liệu đính kèm</h3>
                {selectedTicket.sourceRefs.length === 0 ? (
                  <p className="ticket-help">Không có tài liệu đính kèm.</p>
                ) : (
                  <ul className="ticket-simple-list">
                    {selectedTicket.sourceRefs.map((ref, idx) => (
                      <li key={`${ref.documentVersionId ?? "redacted"}-${idx}`}>
                        {ref.redacted
                          ? ref.documentTitle
                          : ref.version === null
                            ? ref.documentTitle
                            : `${ref.documentTitle} (v${ref.version})`}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {answeredEvent ? (
                <section
                  className="ticket-subsection"
                  aria-labelledby="ticket-official-reply-heading"
                >
                  <h3 id="ticket-official-reply-heading">
                    Phản hồi chính thức từ cán bộ
                  </h3>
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
                          key={`stu-ans-src-${ref.documentVersionId ?? "redacted"}-${idx}`}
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
                </section>
              ) : null}

              {closeNotice ? (
                <p role="status" className="form-success">
                  {closeNotice}
                </p>
              ) : null}
              {closeError ? (
                <p role="alert" className="ticket-error">
                  {closeError}
                </p>
              ) : null}

              {activePendingClosure?.uncertain ? (
                <div role="alert" className="ticket-conflict-box">
                  <p>
                    <strong>Chưa xác định được kết quả đóng phiếu:</strong> yêu
                    cầu đóng phiếu ở phiên bản v
                    {activePendingClosure.expectedRevision} đã được gửi nhưng
                    kết nối bị gián đoạn trước khi nhận xác nhận. Hệ thống giữ
                    nguyên khóa đối chiếu để bạn thử lại an toàn.
                  </p>
                  {activePendingClosure.error ? (
                    <p>{activePendingClosure.error}</p>
                  ) : null}
                  <div className="ticket-actions">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={closeBusy || detailActionsBlocked}
                      onClick={handleRetryPendingClosure}
                    >
                      {closeBusy
                        ? "Đang đóng phiếu…"
                        : "Thử đóng phiếu lại (cùng mã đối chiếu)"}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={closeBusy || detailActionsBlocked}
                      onClick={() => void openTicketDetail(selectedTicket.id)}
                    >
                      Kiểm tra trạng thái phiếu
                    </button>
                  </div>
                </div>
              ) : null}

              {selectedTicket.status === "answered" ? (
                <div className="ticket-subsection">
                  <div className="ticket-actions">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={
                        closeBusy ||
                        detailActionsBlocked ||
                        Boolean(activePendingClosure)
                      }
                      onClick={handleCloseTicket}
                    >
                      {closeBusy ? "Đang đóng phiếu…" : "Đóng phiếu tư vấn"}
                    </button>
                  </div>
                </div>
              ) : null}

              {selectedTicket.status === "closed" ? (
                <p className="ticket-banner">
                  Phiếu tư vấn đã được đóng (chỉ đọc) vào lúc{" "}
                  {selectedTicket.closedAt
                    ? formatTime(selectedTicket.closedAt)
                    : ""}
                  . Không thể chỉnh sửa hoặc mở lại phiếu đã đóng.
                </p>
              ) : null}

              <div className="ticket-subsection">
                <h3>Lịch sử sự kiện</h3>
                <ul className="ticket-simple-list">
                  {selectedTicket.events.map((ev) => (
                    <li key={ev.id}>
                      <strong>{EVENT_LABELS[ev.action]}</strong> · v
                      {ev.ticketRevision} · {formatTime(ev.createdAt)}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
