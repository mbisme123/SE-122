import assert from "node:assert/strict";
import test from "node:test";
import {
  formatGeminiDocumentInput,
  formatGeminiQuestionInput,
} from "../../src/modules/knowledge/public.ts";

test("formats document and question retrieval inputs without changing original text", () => {
  const content = "Nội dung tài liệu";
  assert.equal(
    formatGeminiDocumentInput("Quy chế", content),
    "title: Quy chế | text: Nội dung tài liệu",
  );
  assert.equal(
    formatGeminiDocumentInput(null, content),
    "title: none | text: Nội dung tài liệu",
  );
  assert.equal(
    formatGeminiQuestionInput("Điều kiện?"),
    "task: question answering | query: Điều kiện?",
  );
  assert.equal(content, "Nội dung tài liệu");
});
