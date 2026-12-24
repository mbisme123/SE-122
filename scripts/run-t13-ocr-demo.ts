import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { factCovered } from "./run-t13-chat-candidates.ts";

/**
 * Independent OCR sidecar demo. Not a T13 contract result.
 * Does not read or rewrite held-out datasets.
 */

const PROBE = ".data/t13-ocr-probe/probe.json";
const OUT_DIR = ".data/t13-ocr-probe";
const OCR_SCRIPT = "scripts/ocr-t13-windows.ps1";

export type ProbeImage = {
  name?: string;
  pngPath: string | null;
  pngSha256: string | null;
  width: number;
  height: number;
  byteLength: number;
};

export type ProbePage = {
  page: number;
  images: ProbeImage[];
};

export type ProbeReport = {
  id: string;
  path: string;
  expectedSha256?: string;
  actualSha256: string;
  shaOk: boolean;
  extractCode: string | null;
  pageCount: number;
  pages: ProbePage[];
};

export type OcrDecodedResult = {
  engineLanguage: string;
  availableLanguages: string[];
  text: string;
};

const TARGET_PAGES: { id: string; pages: number[] }[] = [
  { id: "MOET-22-2021", pages: [1, 8, 9] },
  { id: "MOET-89-2026", pages: [1, 9] },
];

const DEMO_FACTS: {
  id: string;
  page: number;
  facts: string[];
  note: string;
}[] = [
  {
    id: "MOET-22-2021",
    page: 8,
    note: "Dieu 12 page 8; independent fixture, not HELD-CHAT-001 contract",
    facts: [
      "Kết quả học tập cả năm được đánh giá từ mức Đạt trở lên",
      "Kết quả rèn luyện cả năm được đánh giá từ mức Đạt trở lên",
      "Nghỉ học không quá 45 buổi trong một năm học",
    ],
  },
  {
    id: "MOET-89-2026",
    page: 9,
    note: "Dieu 24 page 9; recovering this source alone is not enough for HELD-CHAT-005",
    facts: ["Thông tư 89/2026/TT-BGDĐT có hiệu lực từ ngày 01/12/2026"],
  },
];

export function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function selectPageImage(page: ProbePage) {
  const candidates = page.images.filter(
    (image) => image.pngPath && image.width > 0 && image.height > 0,
  );
  if (!candidates.length) return null;
  const sorted = [...candidates].sort((a, b) => {
    const areaDiff = b.width * b.height - a.width * a.height;
    if (areaDiff !== 0) return areaDiff;
    const dimDiff =
      Math.max(b.width, b.height) - Math.max(a.width, a.height);
    if (dimDiff !== 0) return dimDiff;
    return (a.name ?? a.pngPath ?? "").localeCompare(b.name ?? b.pngPath ?? "");
  });
  const selected = sorted[0]!;
  return {
    image: selected,
    selectionProvenance: {
      rule: "largest_pixel_area_then_max_dimension_ignoring_decoded_bytes",
      candidateCount: candidates.length,
      selectedName: selected.name ?? null,
      selectedArea: selected.width * selected.height,
      selectedDimensions: `${selected.width}x${selected.height}`,
    },
  };
}

export function buildResizedPath(
  outDir: string,
  sourceId: string,
  livePngSha256: string,
  pngPath: string,
) {
  const safeId = sourceId.replace(/[^A-Za-z0-9._-]+/g, "_");
  const hashPrefix = livePngSha256.slice(0, 12);
  return join(outDir, "ocr-input", safeId, `${hashPrefix}-${basename(pngPath)}`);
}

export async function verifyFileSha256(
  filePath: string,
  expectedSha256: string,
  label: string,
) {
  const bytes = await readFile(filePath);
  const liveSha256 = digest(bytes);
  if (liveSha256 !== expectedSha256) {
    throw new Error(`sha256_mismatch:${label}`);
  }
  return { bytes, liveSha256 };
}

export async function prepareImage(
  verifiedPngBytes: Buffer | Uint8Array,
  pngPath: string,
  sourceId: string,
  livePngSha256: string,
  outDir = OUT_DIR,
) {
  const inputBuffer = Buffer.isBuffer(verifiedPngBytes)
    ? verifiedPngBytes
    : Buffer.from(
        verifiedPngBytes.buffer,
        verifiedPngBytes.byteOffset,
        verifiedPngBytes.byteLength,
      );
  if (digest(inputBuffer) !== livePngSha256) {
    throw new Error(`sha256_mismatch:prepare:${sourceId}`);
  }
  const image = sharp(inputBuffer);
  const meta = await image.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  const maxSide = Math.max(width, height);
  const resizedPath = buildResizedPath(outDir, sourceId, livePngSha256, pngPath);
  const resizedDir = join(
    outDir,
    "ocr-input",
    sourceId.replace(/[^A-Za-z0-9._-]+/g, "_"),
  );
  await mkdir(resizedDir, { recursive: true });
  let pipeline = sharp(inputBuffer);
  if (maxSide > 2500) {
    pipeline = pipeline.resize({
      width: width >= height ? 2500 : undefined,
      height: height > width ? 2500 : undefined,
      withoutEnlargement: true,
    });
  }
  const bytes = await pipeline.png().toBuffer();
  await writeFile(resizedPath, bytes);
  return {
    resizedPath,
    resizedSha256: digest(bytes),
    sourceWidth: width,
    sourceHeight: height,
    resized: maxSide > 2500,
    preparedFromVerifiedBuffer: true as const,
  };
}

export function decodeOcrStdout(stdout: string): OcrDecodedResult {
  const cleaned = stdout.replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    throw new Error("empty_ocr_stdout");
  }
  if (cleaned.includes("\uFFFD")) {
    throw new Error("utf8_replacement_char_detected");
  }
  const parsed = JSON.parse(cleaned) as OcrDecodedResult;
  if (typeof parsed.text !== "string" || parsed.text.includes("\uFFFD")) {
    throw new Error("utf8_replacement_char_in_text");
  }
  return parsed;
}

export function runWindowsOcr(imagePath: string) {
  const attempts = ["vi", "en-US", "profile"];
  const errors: string[] = [];
  for (const language of attempts) {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        OCR_SCRIPT,
        "-ImagePath",
        imagePath,
        "-Language",
        language,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    if (result.status === 0 && result.stdout.trim()) {
      try {
        const parsed = decodeOcrStdout(result.stdout);
        const vietnamesePackAvailable = parsed.availableLanguages.some((tag) =>
          tag.toLowerCase().startsWith("vi"),
        );
        return {
          ok: true as const,
          languageAttempt: language,
          vietnamesePackAvailable,
          humanReviewRequired: true as const,
          ...parsed,
        };
      } catch (error) {
        errors.push(`${language}:decode:${String(error)}`);
      }
    } else {
      errors.push(
        `${language}:exit ${result.status}: ${(result.stderr || result.stdout).slice(0, 400)}`,
      );
    }
  }
  return { ok: false as const, errors };
}

async function main() {
  const probe = JSON.parse(await readFile(PROBE, "utf8")) as {
    countsAsContract: boolean;
    reports: ProbeReport[];
  };

  const ocrPages: Record<string, unknown>[] = [];
  for (const target of TARGET_PAGES) {
    const report = probe.reports.find((item) => item.id === target.id);
    if (!report) {
      ocrPages.push({ id: target.id, error: "missing_probe_report" });
      continue;
    }
    const expectedPdfSha = report.expectedSha256 ?? report.actualSha256;
    const { liveSha256: livePdfSha256 } = await verifyFileSha256(
      report.path,
      expectedPdfSha,
      `pdf:${report.id}`,
    );
    for (const pageNumber of target.pages) {
      const page = report.pages.find((item) => item.page === pageNumber);
      const selected = page ? selectPageImage(page) : null;
      if (!selected?.image.pngPath || !selected.image.pngSha256) {
        ocrPages.push({
          id: target.id,
          page: pageNumber,
          error: "missing_page_png",
        });
        continue;
      }
      const { bytes: verifiedPngBytes, liveSha256: livePngSha256 } =
        await verifyFileSha256(
          selected.image.pngPath,
          selected.image.pngSha256,
          `png:${target.id}:p${pageNumber}`,
        );
      const prepared = await prepareImage(
        verifiedPngBytes,
        selected.image.pngPath,
        target.id,
        livePngSha256,
      );
      const ocr = runWindowsOcr(prepared.resizedPath);
      ocrPages.push({
        id: target.id,
        page: pageNumber,
        originalPdf: report.path,
        originalPdfSha256: livePdfSha256,
        pdfShaVerifiedAtRuntime: true,
        extractCode: report.extractCode,
        pngPath: selected.image.pngPath,
        pngSha256: livePngSha256,
        pngShaVerifiedAtRuntime: true,
        pngSize: `${selected.image.width}x${selected.image.height}`,
        selectionProvenance: selected.selectionProvenance,
        ...prepared,
        ocr,
        countsAsContract: false,
      });
    }
  }

  const factChecks = DEMO_FACTS.map((demo) => {
    const page = ocrPages.find(
      (item) => "ocr" in item && item.id === demo.id && item.page === demo.page,
    ) as
      | {
          ocr: {
            ok: boolean;
            text?: string;
            engineLanguage?: string;
            vietnamesePackAvailable?: boolean;
          };
        }
      | undefined;
    const text = page?.ocr && page.ocr.ok ? page.ocr.text ?? "" : "";
    return {
      id: demo.id,
      page: demo.page,
      note: demo.note,
      engineLanguage: page?.ocr.engineLanguage ?? null,
      vietnamesePackAvailable: page?.ocr.vietnamesePackAvailable ?? false,
      humanReviewRequired: true,
      contentAcceptance: "unverified_requires_human_review",
      ocrChars: text.length,
      facts: demo.facts.map((fact) => ({
        fact,
        covered: text.length > 0 ? factCovered(text, fact) : false,
      })),
      countsAsContract: false,
    };
  });

  const summary = {
    generatedAt: new Date().toISOString(),
    countsAsContract: false,
    heldChat005:
      "Official mapping still requires both MOET-89-2026 and MOET-22-2021 readable together. One recovered source is not a contract run.",
    ocrLanguageNote:
      "Windows OCR en-US fallback is recorded separately; do not claim Vietnamese content passes without human review.",
    ocrPages,
    factChecks,
  };

  await writeFile(
    join(OUT_DIR, "ocr-demo.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(
    JSON.stringify({ factChecks, pageCount: ocrPages.length }, null, 2),
  );
}

if (import.meta.main) {
  await main();
}
