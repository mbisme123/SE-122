import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const manifestPath = resolve(root, "data/corpus/manifest.json");
const referencesPath = resolve(root, "data/academic-references.json");
const sourceRegisterPath = resolve(root, "docs/research/source-register.csv");
const officialHosts = new Set([
  "thptnguyenthiminhkhai.hcm.edu.vn",
  "filethpt.hcm.shieldix.app",
  "filethpt.hcm.shieldixcloud.com",
  "vanban.chinhphu.vn",
  "datafiles.chinhphu.vn",
  "chinhsachonline.chinhphu.vn",
  "congbao.chinhphu.vn",
]);

test("corpus rejects missing provenance, duplicate documents and unsafe storage", () => {
  assert.ok(
    existsSync(manifestPath),
    "A reproducible corpus manifest is required",
  );
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.ok(manifest.items.length >= 20 && manifest.items.length <= 40);
  const ids = new Set<string>();
  const urls = new Set<string>();
  const hashes = new Set<string>();
  for (const item of manifest.items) {
    for (const field of [
      "id",
      "title",
      "issuer",
      "retrievedAt",
      "officialUrl",
      "mediaType",
      "accessLevel",
      "applicability",
      "limitations",
      "verification",
    ]) {
      assert.ok(
        typeof item[field] === "string" && item[field].trim(),
        `${item.id}: ${field}`,
      );
    }
    assert.match(item.retrievedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(
      item.documentDate || item.publicationDate,
      `${item.id}: dated source`,
    );
    for (const date of [
      item.documentDate,
      item.publicationDate,
      item.effective.from,
      item.effective.until,
    ].filter(Boolean)) {
      assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
    }
    assert.ok(item.effective.status && item.effective.basis);
    assert.ok(Array.isArray(item.amendments) && Array.isArray(item.supersedes));
    assert.ok(Array.isArray(item.locators) && item.locators.length);
    assert.ok(
      item.rights.status && item.rights.basis && item.rights.evidenceUrl,
    );
    assert.equal(item.accessLevel, "public");
    assert.ok(!ids.has(item.id), `Duplicate ID ${item.id}`);
    ids.add(item.id);
    const url = new URL(item.officialUrl);
    assert.equal(url.protocol, "https:");
    assert.ok(
      officialHosts.has(url.hostname),
      `Unofficial host ${url.hostname}`,
    );
    assert.equal(url.username + url.password + url.port + url.hash, "");
    assert.ok(!urls.has(url.href), `Duplicate URL ${url.href}`);
    urls.add(url.href);
    assert.equal(item.retrieval.status, 200);
    assert.equal(item.retrieval.finalUrl, item.officialUrl);
    assert.match(item.sha256, /^[a-f0-9]{64}$/);
    assert.ok(!hashes.has(item.sha256), `Duplicate content ${item.id}`);
    hashes.add(item.sha256);
    if (item.rights.status === "redistributable") {
      assert.ok(item.localPath, `${item.id}: retain permitted original bytes`);
    } else {
      assert.equal(item.localPath, null);
      assert.ok(item.rights.restriction);
    }
    if (item.localPath !== null) {
      assert.ok(!isAbsolute(item.localPath) && !item.localPath.includes("\\"));
      assert.ok(item.localPath.startsWith("data/corpus/originals/"));
      const base = realpathSync(resolve(root, "data/corpus/originals"));
      const local = realpathSync(resolve(root, item.localPath));
      const child = relative(base, local);
      assert.ok(
        child && !child.startsWith("..") && !isAbsolute(child),
        "No path or symlink escape",
      );
      assert.equal(
        createHash("sha256").update(readFileSync(local)).digest("hex"),
        item.sha256,
      );
    }
  }
  const references = JSON.parse(
    readFileSync(resolve(root, "data/academic-references.json"), "utf8"),
  );
  for (const rule of references.rules) {
    const source = manifest.items.find(
      (item: { id: string }) => item.id === rule.sourceId,
    );
    assert.ok(source, `${rule.id}: corpus source must exist`);
    if (rule.status !== "reference_only") {
      assert.equal(source.verification, "verified");
      assert.equal(source.effective.status, "effective");
      assert.ok(source.effective.from <= references.referenceDate);
      assert.ok(
        !source.effective.until ||
          references.referenceDate < source.effective.until,
      );
      for (const id of rule.corpusSourceIds ?? []) {
        assert.equal(
          manifest.items.find((item: { id: string }) => item.id === id)
            ?.verification,
          "verified",
        );
      }
    }
  }
});

test("selected inference endpoints cannot leave the local machine", () => {
  assert.ok(existsSync(manifestPath), "Provider decisions must be recorded");
  const { provider } = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const address of [provider.llmBaseUrl, provider.embeddingBaseUrl]) {
    const url = new URL(address);
    assert.equal(url.protocol, "http:");
    assert.ok(["127.0.0.1", "[::1]"].includes(url.hostname));
    assert.equal(url.username + url.password + url.search + url.hash, "");
  }
  assert.equal(provider.externalBudgetVnd, 0);
  assert.equal(provider.cloudEnabled, false);
  assert.ok(
    provider.llmModel && provider.embeddingModel && provider.fallbackModel,
  );
  assert.equal(provider.maxPilotCalls, 80);
  assert.equal(provider.maxInputTokensPerCall, 8192);
  assert.equal(provider.maxOutputTokensPerCall, 1024);
  assert.equal(provider.requestTimeoutSeconds, 60);
  assert.equal(provider.embeddingTimeoutSeconds, 15);
  assert.equal(provider.smokeStatus, "blocked_not_installed");
});

test("T01 locks the source register, verified simulation rules and planning limits", () => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const references = JSON.parse(readFileSync(referencesPath, "utf8"));
  const sourceRegister = readFileSync(sourceRegisterPath, "utf8");

  assert.equal(manifest.project.internalTargetDate, "2027-01-29");
  assert.equal(manifest.project.externalSubmissionDeadline, null);
  assert.equal(manifest.project.owner, "project author");
  assert.equal(manifest.project.realPersonalDataAllowed, false);

  for (const item of manifest.items) {
    assert.ok(!item.id.startsWith("THPT-NTH-"), `Old school ID ${item.id}`);
    assert.doesNotMatch(item.officialUrl, /nguyenthuonghien/i);
    assert.match(sourceRegister, new RegExp(`"${item.id}"`));
  }
  for (const historicalId of ["THPT-NTMK-05", "THPT-NTMK-15"]) {
    const item = manifest.items.find(
      (entry: { id: string }) => entry.id === historicalId,
    );
    assert.ok(item, `${historicalId} must exist in manifest`);
    assert.equal(item.effective.status, "historical", historicalId);
  }

  assert.equal(references.rules.length, 3);
  for (const rule of references.rules) {
    assert.equal(rule.status, "verified_for_simulation");
    assert.equal(rule.effectiveDate, "2021-09-05");
    assert.equal(rule.reviewOn, "2026-12-01");
    assert.deepEqual(rule.corpusSourceIds, [
      "MOET-22-2021",
      "MOET-GUIDANCE-2025",
      "MOET-89-2026",
    ]);
    assert.equal(rule.decisionAuthority, "staff");
  }
});

test("T01 public catalogue and corpus agree on source identity and effective dates", () => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const references = JSON.parse(readFileSync(referencesPath, "utf8"));
  for (const source of references.sources) {
    const item = manifest.items.find(
      (entry: { id: string }) => entry.id === source.id,
    );
    assert.ok(
      item,
      `${source.id}: public source must be traceable to the corpus`,
    );
    assert.equal(item.title, source.title, source.id);
    assert.equal(item.effective.from, source.effectiveDate, source.id);
    if (source.documentUrl)
      assert.equal(item.officialUrl, source.documentUrl, source.id);
    if (item.effective.status === "future")
      assert.ok(item.effective.from > references.referenceDate, source.id);
  }
});

test("T01 dated evidence uses real calendar dates and ordered effective intervals", () => {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const item of manifest.items) {
    for (const date of [
      item.documentDate,
      item.publicationDate,
      item.effective.from,
      item.effective.until,
    ].filter(Boolean)) {
      assert.equal(
        new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10),
        date,
        item.id,
      );
    }
    if (item.effective.until) {
      assert.ok(item.effective.from, `${item.id}: expiry needs a start date`);
      assert.ok(item.effective.from < item.effective.until, item.id);
    }
    const retrieved = Date.parse(item.retrievedAt);
    assert.ok(Number.isFinite(retrieved), item.id);
    for (const date of [item.documentDate, item.publicationDate].filter(
      Boolean,
    ))
      assert.ok(Date.parse(`${date}T00:00:00Z`) <= retrieved, item.id);
  }
});
