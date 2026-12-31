/** Allowed application-level dependencies; access is through a public module API. */
export const moduleDependencies = {
  identity: [],
  knowledge: ["identity"],
  chat: ["identity", "knowledge"],
  academic: ["identity", "knowledge"],
  tickets: ["identity", "knowledge", "chat"],
  evaluation: ["identity", "knowledge"],
  "student-management": ["identity"],
  grades: ["identity", "student-management", "timetable"],
  timetable: ["identity", "student-management"],
  "test-generation": ["identity"],
} as const satisfies Record<string, readonly string[]>;

export type ModuleName = keyof typeof moduleDependencies;
