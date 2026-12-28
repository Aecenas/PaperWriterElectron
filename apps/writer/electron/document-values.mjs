// Shared by the renderer and Electron. Keep this synchronous and free of
// Node, DOM and application imports. Only the host may validate stored files.
export const DOCUMENT_SCHEMA_VERSION = 3;
export const DEFAULT_CITATION_STYLE = Object.freeze({
  styleId: "gb-t-7714-2015-numeric",
  locale: "zh-CN",
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_CSL_SERIALIZED_CHARS = 64 * 1024;
const LEGACY_RESEARCH_SOURCE_ID_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

export function isDocumentId(value) {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

export function normalizeDocumentId(value) {
  return isDocumentId(value) ? value.trim().toLowerCase() : "";
}

/**
 * Portable citation snapshots may point at either the independent v0.9.6
 * research library (a UUID pair) or a legacy v0.9.5 workspace source (the
 * historical source id alone).  A library field always opts into the paired
 * format, so incomplete or malformed pairs cannot be reinterpreted as legacy
 * links by accident.
 */
export function citationResearchIdentity(source, readLegacyId) {
  const input = source && typeof source === "object" && !Array.isArray(source) ? source : {};
  if (Object.prototype.hasOwnProperty.call(input, "researchLibraryId")) {
    const researchLibraryId = normalizeDocumentId(input.researchLibraryId);
    const researchSourceId = normalizeDocumentId(input.researchSourceId);
    return researchLibraryId && researchSourceId ? { researchLibraryId, researchSourceId } : {};
  }
  const researchSourceId = readLegacyId(input.researchSourceId);
  return LEGACY_RESEARCH_SOURCE_ID_PATTERN.test(researchSourceId) ? { researchSourceId } : {};
}

// Renderer and stored-document keys have different historical trimming
// rules. Keep those at the boundary while sharing traversal and limits.
export function normalizeCslObject(value, normalizeKey) {
  function visit(value, depth = 0) {
    if (depth > 8) return undefined;
    if (typeof value === "string") return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, 20_000);
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value === "boolean" || value === null) return value;
    if (Array.isArray(value)) {
      return value.slice(0, 500).map((item) => visit(item, depth + 1)).filter((item) => item !== undefined);
    }
    if (!value || typeof value !== "object") return undefined;
    const result = {};
    for (const [key, item] of Object.entries(value).slice(0, 500)) {
      const safeKey = normalizeKey(key);
      if (!safeKey || safeKey === "__proto__" || safeKey === "constructor" || safeKey === "prototype") continue;
      const safeValue = visit(item, depth + 1);
      if (safeValue !== undefined) result[safeKey] = safeValue;
    }
    return result;
  }
  const result = visit(value);
  if (!result || typeof result !== "object" || Array.isArray(result)) return {};
  try {
    return JSON.stringify(result).length <= MAX_CSL_SERIALIZED_CHARS ? result : {};
  } catch {
    return {};
  }
}
