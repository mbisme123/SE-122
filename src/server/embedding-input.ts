export function formatGeminiDocumentInput(
  title: string | null,
  content: string,
): string {
  return `title: ${title?.trim() || "none"} | text: ${content}`;
}

export function formatGeminiQuestionInput(query: string): string {
  return `task: question answering | query: ${query}`;
}
