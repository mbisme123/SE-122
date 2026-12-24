import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import {
  getDocument,
  ImageKind,
  OPS,
  VerbosityLevel,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractDocument } from "../src/modules/knowledge/infrastructure/document-extraction.ts";

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve("pdfjs-dist/package.json"));
const wasmUrl = `${pathToFileURL(join(pdfjsRoot, "wasm")).href}/`;

/**
 * Diagnostic-only scan probe for T13 unmapped chat PDFs.
 * Does not alter extractDocument, corpus originals, held-out, or oracles.
 */

const OUT_DIR = ".data/t13-ocr-probe";

const TARGETS = [
  {
    id: "MOET-22-2021",
    path: "data/corpus/originals/MOET-22-2021.pdf",
    sha256:
      "3603d1aa91658b3d92172694891f5cc41ba3bb8c207554cb35875be562a3a885",
  },
  {
    id: "MOET-89-2026",
    path: "data/corpus/originals/MOET-89-2026.pdf",
    sha256:
      "ca45c95b80d4e7ac98793859a09f848a92061d46f0fe9485f1166f391241822f",
  },
] as const;

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeText(text: string) {
  return text
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
}

type PageProbe = {
  page: number;
  rawItemCount: number;
  rawCharCount: number;
  normalizedLength: number;
  sample: string;
  imageOps: number;
  images: {
    name: string;
    width: number;
    height: number;
    kind: number;
    pixelSha256: string;
    pngPath: string | null;
    pngSha256: string | null;
    byteLength: number;
    error?: string;
  }[];
};

async function waitObj<T>(
  container: { get: (name: string, callback?: (value: unknown) => void) => unknown },
  name: string,
) {
  const immediate = container.get(name) as T | undefined;
  if (immediate) return immediate;
  return await new Promise<T>((resolve, reject) => {
    try {
      container.get(name, (value: unknown) => resolve(value as T));
    } catch (error) {
      reject(error);
    }
  });
}

function channelsForKind(kind: number) {
  if (kind === ImageKind.GRAYSCALE_1BPP) return 1;
  if (kind === ImageKind.RGB_24BPP) return 3;
  if (kind === ImageKind.RGBA_32BPP) return 4;
  return null;
}

function unpackGray1Bpp(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
) {
  const rowBytes = (width + 7) >> 3;
  const pixels = Buffer.alloc(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * rowBytes;
    for (let x = 0; x < width; x += 1) {
      const byte = data[row + (x >> 3)] ?? 0;
      const bit = (byte >> (7 - (x & 7))) & 1;
      pixels[y * width + x] = bit ? 255 : 0;
    }
  }
  return pixels;
}

function toPngBuffer(
  img: {
    width: number;
    height: number;
    kind: number;
    data: Uint8ClampedArray | Uint8Array;
  },
) {
  if (img.kind === ImageKind.GRAYSCALE_1BPP) {
    return sharp(unpackGray1Bpp(img.data, img.width, img.height), {
      raw: { width: img.width, height: img.height, channels: 1 },
    })
      .png()
      .toBuffer();
  }
  const channels = channelsForKind(img.kind);
  if (!channels) {
    throw new Error(`unsupported_image_kind:${img.kind}`);
  }
  return sharp(Buffer.from(img.data), {
    raw: { width: img.width, height: img.height, channels },
  })
    .png()
    .toBuffer();
}

async function probePdf(target: (typeof TARGETS)[number]) {
  const bytes = await readFile(target.path);
  const fileSha256 = digest(bytes);
  const shaOk = fileSha256 === target.sha256;
  let extractCode: string | null = null;
  try {
    await extractDocument({ bytes, mediaType: "application/pdf" });
  } catch (error) {
    extractCode =
      error instanceof Error && "code" in error
        ? String((error as { code?: string }).code ?? error.message)
        : String(error);
  }

  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    stopAtErrors: false,
    useWorkerFetch: false,
    useSystemFonts: false,
    useWasm: true,
    wasmUrl,
    enableXfa: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  const document = await loadingTask.promise;
  const pages: PageProbe[] = [];
  const outPages = join(OUT_DIR, target.id);
  await mkdir(outPages, { recursive: true });

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    try {
      const content = await page.getTextContent();
      let source = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        source += item.str;
        source += item.hasEOL ? "\n" : " ";
      }
      const opList = await page.getOperatorList();
      const images: PageProbe["images"] = [];
      for (let i = 0; i < opList.fnArray.length; i += 1) {
        const fn = opList.fnArray[i];
        const paintJpegXObject = (OPS as Record<string, number>).paintJpegXObject;
        if (
          fn !== OPS.paintImageXObject &&
          fn !== paintJpegXObject &&
          fn !== OPS.paintImageXObjectRepeat &&
          fn !== OPS.paintImageMaskXObject
        ) {
          continue;
        }
        const name = String(opList.argsArray[i]?.[0] ?? "");
        if (!name) continue;
        try {
          let img:
            | {
                width: number;
                height: number;
                kind: number;
                data: Uint8ClampedArray | Uint8Array;
              }
            | undefined;
          try {
            img = await waitObj(page.objs, name);
          } catch {
            img = await waitObj(page.commonObjs, name);
          }
          if (!img?.data || !img.width) {
            throw new Error("image_unresolved");
          }
          const pixelSha256 = digest(
            new Uint8Array(
              img.data.buffer,
              img.data.byteOffset,
              img.data.byteLength,
            ),
          );
          const pngName = `p${String(pageNumber).padStart(3, "0")}-${name.replaceAll(/[^A-Za-z0-9_-]/g, "_")}.png`;
          const pngPath = join(outPages, pngName);
          const png = await toPngBuffer(img);
          await writeFile(pngPath, png);
          images.push({
            name,
            width: img.width,
            height: img.height,
            kind: img.kind,
            pixelSha256,
            pngPath,
            pngSha256: digest(png),
            byteLength: img.data.byteLength,
          });
        } catch (error) {
          images.push({
            name,
            width: 0,
            height: 0,
            kind: 0,
            pixelSha256: "",
            pngPath: null,
            pngSha256: null,
            byteLength: 0,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      pages.push({
        page: pageNumber,
        rawItemCount: content.items.length,
        rawCharCount: source.length,
        normalizedLength: normalizeText(source).length,
        sample: normalizeText(source).slice(0, 120),
        imageOps: images.length,
        images,
      });
    } finally {
      page.cleanup();
    }
  }

  try {
    await loadingTask.destroy();
  } catch {
    // Probe cleanup must not replace the diagnostic record.
  }

  return {
    id: target.id,
    path: target.path,
    fileName: basename(target.path),
    byteLength: bytes.length,
    expectedSha256: target.sha256,
    actualSha256: fileSha256,
    shaOk,
    extractCode,
    pageCount: document.numPages,
    pages,
  };
}

const reports = [];
for (const target of TARGETS) {
  reports.push(await probePdf(target));
}

const summary = {
  generatedAt: new Date().toISOString(),
  countsAsContract: false,
  method:
    "Keep original PDF SHA-256. Export per-page image XObjects with page number and pixel/png checksums. OCR is a sidecar, never a replacement original.",
  reports,
};

await mkdir(OUT_DIR, { recursive: true });
await writeFile(
  join(OUT_DIR, "probe.json"),
  `${JSON.stringify(summary, null, 2)}\n`,
);

const lines = reports.map((report) => {
  const withText = report.pages.filter((page) => page.normalizedLength > 0).length;
  const images = report.pages.reduce((sum, page) => sum + page.images.length, 0);
  return `${report.id}: pages=${report.pageCount} shaOk=${report.shaOk} extract=${report.extractCode} pagesWithText=${withText} images=${images}`;
});
console.log(lines.join("\n"));
console.log(`wrote ${join(OUT_DIR, "probe.json")}`);
