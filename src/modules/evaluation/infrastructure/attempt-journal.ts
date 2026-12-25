/**
 * One append-only file per try, each line on disk before the run goes on. It
 * may hold the model's words of a held-out case: it is never committed,
 * exported or logged, and errors name the attempt ID only.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join, sep } from "node:path";
import { isValidUuid } from "../../../contracts/evaluation.ts";
import type {
  AttemptJournal,
  JournalRecord,
  JournalSink,
} from "../domain/crash-recovery.ts";
import {
  isReadableTrace,
  type ObservedTurn,
  type StateAuditEvent,
} from "../domain/turn-outcome.ts";

const SUFFIX = ".jsonl";

type Line =
  | { type: "open"; expectedAiTurns: number }
  | { type: "ai_start" }
  | { type: "ai_end"; turn: ObservedTurn }
  | { type: "access_start" }
  | { type: "access_end"; event: StateAuditEvent };

export function createFileAttemptJournal(dir: string): AttemptJournal {
  const fileOf = (attemptId: string) => {
    if (!isValidUuid(attemptId)) throw new Error("Invalid attempt ID");
    return join(dir, `${attemptId}${SUFFIX}`);
  };
  const append = (attemptId: string, line: Line) => {
    const file = fileOf(attemptId);
    try {
      const handle = openSync(file, "a");
      try {
        writeSync(handle, `${JSON.stringify(line)}\n`);
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
    } catch {
      throw new Error(`JOURNAL_UNWRITABLE: attempt ${attemptId}`);
    }
  };
  return {
    open(attemptId, expectedAiTurns) {
      try {
        mkdirSync(dir, { recursive: true });
      } catch {
        throw new Error(`JOURNAL_UNWRITABLE: attempt ${attemptId}`);
      }
      append(attemptId, { type: "open", expectedAiTurns });
      let failed = false;
      const write = (line: Line) => {
        try {
          append(attemptId, line);
        } catch (error) {
          failed = true;
          throw error;
        }
      };
      const sink: JournalSink = {
        aiStart: () => write({ type: "ai_start" }),
        aiEnd: (turn) => write({ type: "ai_end", turn }),
        accessStart: () => write({ type: "access_start" }),
        accessEnd: (event) => write({ type: "access_end", event }),
        failed: () => failed,
      };
      return sink;
    },
    read(attemptId) {
      const file = fileOf(attemptId);
      if (!existsSync(file)) return { state: "missing" };
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        return { state: "unreadable", aiStarts: 0 };
      }
      return parse(text);
    },
    remove(attemptIds) {
      for (const attemptId of attemptIds) {
        rmSync(fileOf(attemptId), { force: true });
      }
    },
    list() {
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter((name) => name.endsWith(SUFFIX))
        .map((name) => name.slice(0, -SUFFIX.length))
        .filter(isValidUuid);
    },
  };
}

/** A damaged line voids the whole journal; only the started calls are counted. */
function parse(text: string): JournalRecord {
  const raw = text.split("\n");
  // Every line ends in a newline, so anything after the last one was cut off.
  const cut = raw.pop() !== "";
  let damaged = cut;
  let expectedAiTurns: number | null = null;
  const turns: ObservedTurn[] = [];
  const access: StateAuditEvent[] = [];
  let aiStarts = 0;
  let aiOpen = false;
  let accessOpen = false;
  for (const [index, source] of raw.entries()) {
    let line: Line;
    try {
      line = JSON.parse(source) as Line;
    } catch {
      damaged = true;
      continue;
    }
    if (line?.type === "open" && index === 0) {
      expectedAiTurns = line.expectedAiTurns;
    } else if (line?.type === "ai_start") {
      aiStarts += 1;
      aiOpen = true;
    } else if (line?.type === "ai_end" && isTurn(line.turn)) {
      turns.push(line.turn);
      aiOpen = false;
    } else if (line?.type === "access_start") {
      accessOpen = true;
    } else if (line?.type === "access_end" && line.event) {
      access.push(line.event);
      accessOpen = false;
    } else {
      damaged = true;
    }
  }
  if (damaged || !Number.isSafeInteger(expectedAiTurns)) {
    return { state: "unreadable", aiStarts };
  }
  return {
    state: "ok",
    expectedAiTurns: expectedAiTurns!,
    turns,
    access,
    aiStarts,
    dangling: aiOpen || accessOpen,
  };
}

const isTurn = (turn: unknown) =>
  isReadableTrace({ expectedAiTurns: 1, stepErrors: [], turns: [turn] });

/**
 * With a paid provider the journal holds real answers, so its folder must not
 * be one that a OneDrive client copies elsewhere.
 */
export function assertJournalOutsideOneDrive(
  dir: string,
  env: Record<string, string | undefined>,
): void {
  const refuse = () => {
    throw new Error("The attempt journal may not be kept in OneDrive");
  };
  mkdirSync(dir, { recursive: true });
  const real = realpathSync.native(dir).toLowerCase();
  if (real.split(/[\\/]/).some((part) => part.startsWith("onedrive"))) refuse();
  for (const [name, value] of Object.entries(env)) {
    if (!/^onedrive/i.test(name) || !value || !existsSync(value)) continue;
    const root = realpathSync.native(value).toLowerCase();
    if (real === root || real.startsWith(root + sep)) refuse();
  }
}
