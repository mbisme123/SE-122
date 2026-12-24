import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { loadPinnedChatArtifacts } from "../../scripts/run-t13-chat-candidates.ts";
import {
  buildResizedPath,
  decodeOcrStdout,
  digest,
  prepareImage,
  selectPageImage,
  verifyFileSha256,
} from "../../scripts/run-t13-ocr-demo.ts";

test("buildResizedPath isolates resized outputs by source ID and PNG hash for identical page basenames", () => {
  const tt22 = buildResizedPath(
    ".data/t13-ocr-probe",
    "MOET-22-2021",
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ".data/t13-ocr-probe/MOET-22-2021/p009-img_p8_1.png",
  );
  const tt89 = buildResizedPath(
    ".data/t13-ocr-probe",
    "MOET-89-2026",
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    ".data/t13-ocr-probe/MOET-89-2026/p009-img_p8_1.png",
  );
  assert.notEqual(tt22, tt89);
  assert.match(tt22, /MOET-22-2021/);
  assert.match(tt22, /aaaaaaaaaaaa-p009-img_p8_1\.png$/);
  assert.match(tt89, /MOET-89-2026/);
  assert.match(tt89, /bbbbbbbbbbbb-p009-img_p8_1\.png$/);
});

test("selectPageImage chooses largest pixel area over larger decoded byteLength watermark and records provenance", () => {
  const selected = selectPageImage({
    page: 1,
    images: [
      {
        name: "img_p0_2",
        width: 1597,
        height: 810,
        pngPath: ".data/t13-ocr-probe/MOET-22-2021/p001-img_p0_2.png",
        pngSha256: "d".repeat(64),
        byteLength: 5174280,
      },
      {
        name: "img_p0_1",
        width: 2171,
        height: 3042,
        pngPath: ".data/t13-ocr-probe/MOET-22-2021/p001-img_p0_1.png",
        pngSha256: "c".repeat(64),
        byteLength: 827424,
      },
    ],
  });
  assert.ok(selected);
  assert.equal(selected.image.name, "img_p0_1");
  assert.equal(selected.selectionProvenance.candidateCount, 2);
  assert.equal(selected.selectionProvenance.selectedArea, 2171 * 3042);
  assert.equal(selected.selectionProvenance.selectedDimensions, "2171x3042");
});

test("decodeOcrStdout preserves Vietnamese UTF-8 and rejects U+FFFD replacement characters", () => {
  const sample =
    "Thông tư 89/2026/TT-BGDĐT có hiệu lực từ ngày 01/12/2026";
  const decoded = decodeOcrStdout(
    `\uFEFF${JSON.stringify({
      engineLanguage: "en-US",
      availableLanguages: ["en-US"],
      text: sample,
    })}`,
  );
  assert.equal(decoded.text, sample);
  assert.equal(decoded.text.includes("\uFFFD"), false);

  assert.throws(
    () =>
      decodeOcrStdout(
        JSON.stringify({
          engineLanguage: "en-US",
          availableLanguages: ["en-US"],
          text: "Th\uFFFDng t\uFFFD 89",
        }),
      ),
    /utf8_replacement_char/,
  );

  // Verify PowerShell UTF-8 stdout encoding emits Vietnamese without U+FFFD
  const ps = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "$u=[System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=$u; $OutputEncoding=$u; $j=([pscustomobject]@{engineLanguage='en-US';availableLanguages=@('en-US');text=\"Th$([char]0x00F4)ng t$([char]0x01B0) 89/2026/TT-BGD$([char]0x0110)T\"}|ConvertTo-Json -Compress); [Console]::Out.WriteLine($j)",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(ps.status, 0);
  const roundtrip = decodeOcrStdout(ps.stdout);
  assert.equal(roundtrip.text, "Thông tư 89/2026/TT-BGDĐT");
});

test("verifyFileSha256 hashes live file bytes at runtime and rejects mismatch", async () => {
  const { corpus } = loadPinnedChatArtifacts();
  const tt89 = corpus.items.find((item) => item.id === "MOET-89-2026");
  assert.ok(tt89?.localPath);
  const ok = await verifyFileSha256(
    tt89.localPath,
    tt89.sha256,
    "pdf:MOET-89-2026",
  );
  assert.equal(ok.liveSha256, tt89.sha256);
  await assert.rejects(
    verifyFileSha256(tt89.localPath, "0".repeat(64), "pdf:MOET-89-2026"),
    /sha256_mismatch:pdf:MOET-89-2026/,
  );
});

test("prepareImage uses the already-verified PNG buffer even if the source path is overwritten concurrently", async () => {
  const dir = await mkdtemp(join(tmpdir(), "t13-ocr-toctou-"));
  try {
    const pngPath = join(dir, "p009-img_p8_1.png");
    const originalBytes = await sharp({
      create: {
        width: 40,
        height: 20,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer();
    const originalSha = digest(originalBytes);
    await writeFile(pngPath, originalBytes);

    // Verify bytes first, then simulate concurrent overwrite at the same path
    const verified = await verifyFileSha256(pngPath, originalSha, "png:test");
    const overwrittenBytes = await sharp({
      create: {
        width: 120,
        height: 90,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .png()
      .toBuffer();
    await writeFile(pngPath, overwrittenBytes);

    const prepared = await prepareImage(
      verified.bytes,
      pngPath,
      "MOET-89-2026",
      verified.liveSha256,
      dir,
    );
    assert.equal(prepared.preparedFromVerifiedBuffer, true);
    assert.equal(prepared.sourceWidth, 40);
    assert.equal(prepared.sourceHeight, 20);
    const written = await readFile(prepared.resizedPath);
    assert.equal(digest(written), prepared.resizedSha256);
    const writtenMeta = await sharp(written).metadata();
    assert.equal(writtenMeta.width, 40);
    assert.equal(writtenMeta.height, 20);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
