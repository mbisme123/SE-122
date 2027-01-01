/** The folder a code segment comes from; its label is "path:first-last". */
export function folderOf(label: string): string {
  const path = label.slice(0, label.lastIndexOf(":"));
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "(gốc)" : path.slice(0, slash);
}
