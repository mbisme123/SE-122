import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  Technique,
  TestCaseDto,
} from "../../../../contracts/test-generation.ts";

export type CaseChange = {
  title: string;
  preconditions: string;
  steps: string[];
  testData: string;
  expected: string;
  note: string;
  technique: string;
};

const TEXTS = [
  ["title", "Tên", 300, 2],
  ["preconditions", "Điều kiện trước", 2000, 2],
  ["steps", "Các bước (mỗi dòng một bước)", undefined, 6],
  ["testData", "Dữ liệu", 2000, 2],
  ["expected", "Kết quả mong đợi", 2000, 3],
  ["note", "Ghi chú", 3000, 3],
] as const;

export function CaseEditor({
  item,
  techniques,
  techniqueLabels,
  busy,
  onSave,
  onClose,
}: {
  item: TestCaseDto;
  techniques: readonly Technique[];
  techniqueLabels: Record<Technique, string>;
  busy: boolean;
  /** Resolves to what went wrong, or to nothing when it was saved. */
  onSave: (change: CaseChange) => Promise<string>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const initial = {
    title: item.title,
    preconditions: item.preconditions,
    steps: item.steps.join("\n"),
    testData: item.testData,
    expected: item.expected,
    note: item.ownNote,
    technique: item.technique as string,
  };
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const changed = Object.entries(initial).some(
    ([key, value]) => draft[key as keyof typeof draft] !== value,
  );
  const set = (key: keyof typeof draft, value: string) =>
    setDraft((current) => ({ ...current, [key]: value }));

  // Closing the dialog itself puts the focus back; onClose then removes it.
  const close = () => dialog.current?.close();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const failure = await onSave({
      ...draft,
      steps: draft.steps.split("\n").filter((step) => step.trim()),
    });
    if (failure) setError(failure);
    else close();
  }

  return (
    <dialog
      ref={dialog}
      className="testgen-editor"
      aria-labelledby="case-editor-title"
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <h2 id="case-editor-title">Sửa {item.code}</h2>
        <p className="testgen-notice">
          Mã, yêu cầu {item.requirementCode} và câu trích được giữ nguyên.
        </p>
        {TEXTS.map(([key, label, max, rows]) => (
          <label key={key}>
            {label}
            <textarea
              value={draft[key]}
              maxLength={max}
              rows={rows}
              onChange={(event) => set(key, event.target.value)}
            />
          </label>
        ))}
        <label>
          Kỹ thuật
          <select
            value={draft.technique}
            onChange={(event) => set("technique", event.target.value)}
          >
            {techniques.map((id) => (
              <option key={id} value={id}>
                {techniqueLabels[id]}
              </option>
            ))}
          </select>
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="action-group">
          <button
            type="submit"
            className="primary-button"
            disabled={busy || !changed}
          >
            Lưu
          </button>
          <button type="button" className="secondary-button" onClick={close}>
            Hủy
          </button>
        </div>
      </form>
    </dialog>
  );
}
