import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

test("reference catalogue preserves provenance and versioned simulation rules", async () => {
  assert.ok(
    existsSync(new URL("../../data/academic-references.json", import.meta.url)),
    "The public reference dataset must exist",
  );
  const { default: references } = await import(
    "../../data/academic-references.json",
    { with: { type: "json" } }
  );
  const hosts = new Set([
    "thptnguyenthiminhkhai.hcm.edu.vn",
    "filethpt.hcm.shieldix.app",
    "filethpt.hcm.shieldixcloud.com",
    "vanban.chinhphu.vn",
    "datafiles.chinhphu.vn",
    "chinhsachonline.chinhphu.vn",
  ]);
  assert.equal(references.school, "THPT Nguyễn Thị Minh Khai, TP.HCM");
  assert.equal(references.sources.length, 11);
  const sourceIds = new Set(references.sources.map((source) => source.id));
  assert.equal(sourceIds.size, references.sources.length);
  assert.deepEqual([...sourceIds].sort(), [
    "HCM-TRANSFER-2025",
    "MOET-13-2026",
    "MOET-22-2021",
    "MOET-24-2024",
    "MOET-89-2026",
    "MOET-GUIDANCE-2025",
    "THPT-NTMK-01",
    "THPT-NTMK-02",
    "THPT-NTMK-03",
    "THPT-NTMK-06",
    "THPT-NTMK-15",
  ]);
  for (const source of references.sources) {
    assert.ok(source.id && source.title && source.scope && source.verification);
    assert.ok(source.provenance && source.article && source.limitations);
    assert.ok(
      [
        "reference_only",
        "verified_for_simulation",
        "verified_supporting_guidance",
        "verified_future_amendment",
      ].includes(source.status),
    );
    for (const address of [source.url, source.documentUrl].filter(Boolean)) {
      const url = new URL(address!);
      assert.equal(url.protocol, "https:");
      assert.ok(
        hosts.has(url.hostname),
        `Unexpected source host: ${url.hostname}`,
      );
      assert.equal(url.username + url.password + url.port, "");
    }
    if (source.effectiveDate !== null) {
      assert.match(source.effectiveDate, /^\d{4}-\d{2}-\d{2}$/);
    }
  }
  const future = references.sources.find((s) => s.id === "MOET-89-2026");
  assert.ok(future);
  assert.equal(future.effectiveDate, "2026-12-01");
  assert.ok(future.effectiveDate > references.referenceDate);
  assert.equal(future.temporalStatus, "future");
  assert.equal(future.verification, "official_text_summary_read");
  assert.equal(future.status, "verified_future_amendment");
  const schoolRules = references.sources.find((s) => s.id === "THPT-NTMK-01");
  assert.ok(schoolRules);
  assert.equal(schoolRules.effectiveDate, null);
  assert.equal(schoolRules.issuedDate, null);
  const historicalPlan = references.sources.find(
    (s) => s.id === "THPT-NTMK-15",
  );
  assert.ok(historicalPlan);
  assert.equal(historicalPlan.temporalStatus, "historical");
  assert.equal(references.rules.length, 3);
  assert.equal(new Set(references.rules.map((rule) => rule.id)).size, 3);
  for (const rule of references.rules) {
    assert.ok(sourceIds.has(rule.sourceId));
    assert.equal(rule.sourceId, "MOET-22-2021");
    assert.equal(rule.status, "verified_for_simulation");
    assert.ok(rule.article && rule.scope);
    assert.equal(rule.blockedBy, null);
    assert.equal(rule.effectiveDate, "2021-09-05");
    assert.equal(rule.reviewOn, "2026-12-01");
    assert.equal(rule.decisionAuthority, "staff");
    assert.deepEqual(rule.grades, [10, 11]);
  }
});
