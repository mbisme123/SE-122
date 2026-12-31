import type { StepResultDto } from "../../../contracts/test-generation.ts";

export type LoopEnd = "finished" | "stopped" | "failed";

/** One request at a time, until the server, the user or repeated errors stop it. */
export async function runLoop(options: {
  step: () => Promise<StepResultDto>;
  shouldStop: () => boolean;
  onProgress: (result: StepResultDto) => void;
  sleep?: (ms: number) => Promise<void>;
}): Promise<LoopEnd> {
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let errors = 0;
  for (;;) {
    if (options.shouldStop()) return "stopped";
    const result = await options.step();
    options.onProgress(result);
    if (result.state === "busy") {
      await sleep(5_000);
      continue;
    }
    errors = result.errorCode ? errors + 1 : 0;
    if (result.stop) return result.errorCode ? "failed" : "finished";
    if (errors >= 3) return "failed";
  }
}
