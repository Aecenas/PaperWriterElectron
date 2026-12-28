const MAX_RELATIVE_PATH_LENGTH = 4096;

export function normalizeWorkspaceRelativePath(value) {
  if (typeof value !== "string") return "";
  const source = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .slice(0, MAX_RELATIVE_PATH_LENGTH);
  if (!source || source.startsWith("/") || /^[a-z]:\//i.test(source)) return "";
  const segments = source.split("/").filter((segment) => segment && segment !== ".");
  if (!segments.length || segments.some((segment) => segment === "..")) return "";
  return segments.join("/");
}
