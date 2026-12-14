import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile as fsReadFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  type ConfigEnvironmentSnapshot,
} from "../../../contracts/evaluation.ts";

const execFileAsync = promisify(execFile);

export type EnvironmentSelection = {
  generationProvider: string;
  generationModelId: string;
  embeddingProvider: string;
  embeddingModelId: string;
  embeddingDimensions: number;
};

export type EnvironmentCollectorDeps = {
  cwd?: string;
  nodeVersion?: string;
  env?: Record<string, string | undefined>;
  readFile?: (filePath: string) => Promise<string>;
  runCommand?: (
    cmd: string,
    args: readonly string[],
  ) => Promise<{ stdout: string }>;
};

function parseNpmVersionFromUserAgent(userAgent?: string): string | null {
  if (!userAgent) return null;
  const match = /\bnpm\/([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/.exec(
    userAgent,
  );
  return match?.[1] ?? null;
}

async function readPackageVersion(
  cwd: string,
  pkgPath: string,
  readFileFn: (filePath: string) => Promise<string>,
): Promise<string | null> {
  try {
    const raw = await readFileFn(
      join(cwd, "node_modules", ...pkgPath.split("/"), "package.json"),
    );
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

export async function collectEnvironmentMetadata(
  selection: EnvironmentSelection,
  deps?: EnvironmentCollectorDeps,
): Promise<ConfigEnvironmentSnapshot> {
  const cwd = deps?.cwd ?? process.cwd();
  const env = deps?.env ?? process.env;
  const nodeVersion = deps?.nodeVersion ?? process.version;
  const readFileFn =
    deps?.readFile ?? ((filePath: string) => fsReadFile(filePath, "utf8"));
  const runCommandFn =
    deps?.runCommand ??
    ((cmd: string, args: readonly string[]) =>
      execFileAsync(cmd, [...args], { cwd, timeout: 3000 }));

  let npm: string | null = parseNpmVersionFromUserAgent(
    env.npm_config_user_agent,
  );
  let npmUnavailableReason: string | null = null;
  if (!npm) {
    try {
      const res = await runCommandFn("npm", ["--version"]);
      const trimmed = res.stdout.trim();
      if (trimmed) {
        npm = trimmed;
      } else {
        npmUnavailableReason = "npm_version_empty";
      }
    } catch {
      npmUnavailableReason = "npm_cli_unavailable";
    }
  }

  const [
    nextVer,
    tsVer,
    pgVer,
    chromaVer,
    pdfjsVer,
    oidcVer,
    reactVer,
    reactDomVer,
    lockRaw,
  ] = await Promise.all([
    readPackageVersion(cwd, "next", readFileFn),
    readPackageVersion(cwd, "typescript", readFileFn),
    readPackageVersion(cwd, "pg", readFileFn),
    readPackageVersion(cwd, "chromadb", readFileFn),
    readPackageVersion(cwd, "pdfjs-dist", readFileFn),
    readPackageVersion(cwd, "openid-client", readFileFn),
    readPackageVersion(cwd, "react", readFileFn),
    readPackageVersion(cwd, "react-dom", readFileFn),
    readFileFn(join(cwd, "package-lock.json")).catch(() => null),
  ]);

  const packageLockSha256 =
    lockRaw !== null
      ? createHash("sha256").update(lockRaw, "utf8").digest("hex")
      : null;

  let commitSha: string | null = null;
  let gitDirty: boolean | null = null;
  let unavailableReason: string | null = null;
  try {
    const head = await runCommandFn("git", ["rev-parse", "HEAD"]);
    const status = await runCommandFn("git", ["status", "--porcelain"]);
    const sha = head.stdout.trim();
    if (/^[0-9a-f]{40}$/i.test(sha)) {
      commitSha = sha.toLowerCase();
      gitDirty = status.stdout.trim().length > 0;
    } else {
      unavailableReason = "git_head_invalid";
    }
  } catch {
    unavailableReason = "git_metadata_unavailable";
  }

  return {
    schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
    runtime: {
      node: nodeVersion,
      npm,
      npmUnavailableReason,
    },
    dependencies: {
      next: nextVer,
      typescript: tsVer,
      pg: pgVer,
      chromadb: chromaVer,
      pdfjsDist: pdfjsVer,
      openidClient: oidcVer,
      react: reactVer,
      reactDom: reactDomVer,
    },
    packageLockSha256,
    sourceControl: {
      commitSha,
      gitDirty,
      unavailableReason,
    },
    models: {
      generation: {
        provider: selection.generationProvider,
        requestedModelId: selection.generationModelId,
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
      embedding: {
        provider: selection.embeddingProvider,
        requestedModelId: selection.embeddingModelId,
        dimensions: selection.embeddingDimensions,
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
    },
  };
}
