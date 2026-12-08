export function formatDocumentInput(
  title: string | null,
  content: string,
): string {
  return `title: ${title?.trim() || "none"} | text: ${content}`;
}

export function formatQuestionInput(query: string): string {
  return `task: question answering | query: ${query}`;
}

export const formatGeminiDocumentInput = formatDocumentInput;
export const formatGeminiQuestionInput = formatQuestionInput;
