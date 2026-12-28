const { createHash } = require("node:crypto");
const {
  boundedSemanticText,
} = require("./interchange-limits.cjs");
const {
  escapeHtml, decodeHtmlEntities, attributeValue, htmlToPlainText,
} = require("./interchange-html.cjs");

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function stableSemanticUuid(kind, seed, attempt = 0) {
  const hex = createHash("sha256").update(`jianjian:${kind}:${seed}:${attempt}`).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20).join("")}`;
}

function normalizedSemanticRawId(value) {
  let result = String(value ?? "");
  for (let index = 0; index < 3; index += 1) {
    const decoded = decodeHtmlEntities(result);
    if (decoded === result) break;
    result = decoded;
  }
  return boundedSemanticText(result, 128).toLowerCase();
}

function normalizeCitationPages(value) {
  let result = String(value ?? "");
  for (let index = 0; index < 3; index += 1) {
    const decoded = decodeHtmlEntities(result);
    if (decoded === result) break;
    result = decoded;
  }
  result = result.split(/["'<>＝=]/, 1)[0];
  return boundedSemanticText(result.replace(/[^\p{L}\p{N}\s,，.;；:：\-–—_/]/gu, ""), 128);
}

function normalizeSemanticCslValue(value, depth = 0) {
  if (depth > 8) return undefined;
  if (typeof value === "string") {
    return boundedSemanticText(value, 20_000);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 500)
      .map((item) => normalizeSemanticCslValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (!value || typeof value !== "object") return undefined;
  const result = {};
  for (const [rawKey, rawValue] of Object.entries(value).slice(0, 500)) {
    const key = boundedSemanticText(rawKey, 100);
    if (
      !key
      || key.startsWith("_")
      || ["__proto__", "prototype", "constructor"].includes(key)
    ) {
      continue;
    }
    const normalized = normalizeSemanticCslValue(rawValue, depth + 1);
    if (normalized !== undefined) result[key] = normalized;
  }
  return result;
}

function normalizeSemanticCsl(value) {
  const normalized = normalizeSemanticCslValue(value);
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    return {};
  }
  try {
    return JSON.stringify(normalized).length <= 64 * 1024
      ? normalized
      : {};
  } catch {
    return {};
  }
}

function normalizeSemanticFields(entry, kind, id) {
  const source = entry && typeof entry === "object" ? entry : { text: entry };
  if (kind === "footnote") return { id, text: boundedSemanticText(source.text) };
  const text = boundedSemanticText(source.text);
  const authors = (Array.isArray(source.authors) ? source.authors : (source.author ? String(source.author).split(/[;,；，]/) : []))
    .slice(0, 100).map((author) => boundedSemanticText(author, 200)).filter(Boolean);
  const inferredCitationKey = !UUID_PATTERN.test(
    normalizedSemanticRawId(source.id || source.sourceId),
  )
    ? source.id || source.sourceId
    : "";
  const citationKey = boundedSemanticText(
    source.citationKey || inferredCitationKey,
    200,
  )
    .replace(/[^a-zA-Z0-9_.:+/-]/g, "-");
  const csl = normalizeSemanticCsl(source.csl);
  const researchLibraryId = normalizedSemanticRawId(
    source.researchLibraryId,
  );
  const researchSourceId = boundedSemanticText(
    source.researchSourceId,
    128,
  );
  return {
    id,
    ...(citationKey ? { citationKey } : {}),
    ...(Object.keys(csl).length ? { csl } : {}),
    type: ["book", "article", "web", "pdf", "report", "thesis", "other"].includes(source.type) ? source.type : "other",
    title: boundedSemanticText(source.title || text || "来源信息缺失", 1000),
    authors,
    year: boundedSemanticText(source.year, 32),
    containerTitle: boundedSemanticText(source.containerTitle, 1000),
    publisher: boundedSemanticText(source.publisher, 500),
    url: /^https?:\/\//i.test(String(source.url || "").trim()) ? boundedSemanticText(source.url, 2048) : "",
    doi: boundedSemanticText(source.doi, 300),
    isbn: boundedSemanticText(source.isbn, 64),
    accessedAt: boundedSemanticText(source.accessedAt, 64),
    pages: boundedSemanticText(source.pages, 128),
    notes: boundedSemanticText(source.notes, 10000),
    ...(UUID_PATTERN.test(researchLibraryId)
      && UUID_PATTERN.test(researchSourceId)
      ? { researchLibraryId, researchSourceId: researchSourceId.toLowerCase() }
      : (
        !source.researchLibraryId
        && /^[a-zA-Z0-9_-]{8,128}$/.test(researchSourceId)
          ? { researchSourceId }
          : {}
      )),
    ...(source.formattedText
      ? { formattedText: boundedSemanticText(source.formattedText, 20_000) }
      : {}),
    ...(text ? { text } : {}),
  };
}

function normalizeSemanticItems(values, kind) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  return values.slice(0, 10000).flatMap((entry, index) => {
    const source = entry && typeof entry === "object" ? entry : { text: entry };
    const rawId = normalizedSemanticRawId(source.id);
    const stableSeed = rawId || `missing:${boundedSemanticText(source.text || source.title)}:${index}`;
    let id = UUID_PATTERN.test(rawId) ? rawId : stableSemanticUuid(kind, stableSeed);
    let attempt = 0;
    while (seen.has(id)) id = stableSemanticUuid(kind, stableSeed, ++attempt);
    seen.add(id);
    return [normalizeSemanticFields(source, kind, id)];
  });
}

function semanticCitationHref(id, pages = "") {
  const normalizedPages = normalizeCitationPages(pages);
  const suffix = normalizedPages ? `&pages=${encodeURIComponent(normalizedPages)}` : "";
  return `#jianjian-citation=${encodeURIComponent(id)}${suffix}`;
}

function citationFromHref(href) {
  const match = /^#jianjian-citation=([^&]+)(?:&pages=([^&]*))?$/i.exec(decodeHtmlEntities(href).trim());
  if (!match) return null;
  try {
    return { id: decodeURIComponent(match[1]).slice(0, 128), pages: normalizeCitationPages(decodeURIComponent(match[2] || "")) };
  } catch {
    return null;
  }
}

function mergeSemanticItems(primary, secondary) {
  const result = [];
  const keys = new Set();
  for (const entry of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])]) {
    if (!entry || typeof entry !== "object") continue;
    const key = boundedSemanticText(entry.id, 128) || `${boundedSemanticText(entry.title || entry.text)}:${result.length}`;
    if (keys.has(key)) continue;
    keys.add(key);
    result.push(entry);
  }
  return result;
}

function canonicalizeSemantics(html, rawFootnotes = [], rawSources = []) {
  let body = String(html || "");
  body = body.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (full, attrs, label) => {
    const citation = citationFromHref(attributeValue(attrs, "href"));
    if (!citation) return full;
    return `<span data-citation-source-id="${escapeHtml(citation.id)}"${citation.pages ? ` data-citation-pages="${escapeHtml(citation.pages)}"` : ""}>${escapeHtml(htmlToPlainText(label))}</span>`;
  });

  const footnoteMap = new Map();
  const sourceMap = new Map();
  const usedFootnoteIds = new Set();
  const usedSourceIds = new Set();
  const allocate = (kind, rawId, seed, map, used) => {
    const key = normalizedSemanticRawId(rawId);
    if (key && map.has(key)) return map.get(key);
    const stableSeed = key || `missing:${seed}`;
    let id = UUID_PATTERN.test(key) ? key : stableSemanticUuid(kind, stableSeed);
    let attempt = 0;
    while (used.has(id)) id = stableSemanticUuid(kind, stableSeed, ++attempt);
    used.add(id);
    if (key) map.set(key, id);
    return id;
  };

  const footnotes = [];
  for (const [index, entry] of (Array.isArray(rawFootnotes) ? rawFootnotes : []).slice(0, 10000).entries()) {
    const source = entry && typeof entry === "object" ? entry : { text: entry };
    const text = boundedSemanticText(source.text);
    const id = allocate("footnote", source.id, `${text}:${index}`, footnoteMap, usedFootnoteIds);
    if (!footnotes.some((item) => item.id === id)) footnotes.push(normalizeSemanticFields(source, "footnote", id));
  }
  const citationSources = [];
  for (const [index, entry] of (Array.isArray(rawSources) ? rawSources : []).slice(0, 10000).entries()) {
    const source = entry && typeof entry === "object" ? entry : { text: entry };
    const seed = boundedSemanticText(source.title || source.text);
    const id = allocate("source", source.id || source.sourceId, `${seed}:${index}`, sourceMap, usedSourceIds);
    if (!citationSources.some((item) => item.id === id)) citationSources.push(normalizeSemanticFields(source, "source", id));
  }

  const footnoteNumberById = new Map();
  body = body.replace(/<sup\b([^>]*)>([\s\S]*?)<\/sup>/gi, (full, attrs, label) => {
    const explicitId = attributeValue(attrs, "data-footnote-id");
    const legacyRef = attributeValue(attrs, "data-footnote-ref");
    if (!explicitId && !legacyRef) return full;
    const rawId = explicitId || (!/^(?:true|false)$/i.test(legacyRef) ? legacyRef : "");
    const id = allocate("footnote", rawId, `${htmlToPlainText(label)}:${footnoteNumberById.size}`, footnoteMap, usedFootnoteIds);
    if (!footnoteNumberById.has(id)) footnoteNumberById.set(id, footnoteNumberById.size + 1);
    if (!footnotes.some((item) => item.id === id)) footnotes.push(normalizeSemanticFields({ text: "脚注内容缺失" }, "footnote", id));
    const remaining = attrs.replace(/\s*data-footnote-(?:id|ref)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "").trim();
    return `<sup${remaining ? ` ${remaining}` : ""} data-footnote-ref="true" data-footnote-id="${id}">${footnoteNumberById.get(id)}</sup>`;
  });

  const citationNumberById = new Map();
  body = body.replace(/<span\b([^>]*\bdata-citation-source-id\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*)>([\s\S]*?)<\/span>/gi, (_full, attrs) => {
    const rawId = attributeValue(attrs, "data-citation-source-id");
    const pages = normalizeCitationPages(attributeValue(attrs, "data-citation-pages"));
    const id = allocate("source", rawId, `reference:${citationNumberById.size}`, sourceMap, usedSourceIds);
    if (!citationNumberById.has(id)) citationNumberById.set(id, citationNumberById.size + 1);
    if (!citationSources.some((item) => item.id === id)) citationSources.push(normalizeSemanticFields({ title: "来源信息缺失" }, "source", id));
    const remaining = attrs.replace(/\s*data-citation-(?:source-id|pages)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "").trim();
    const pageLabel = pages ? `，第 ${pages} 页` : "";
    return `<span${remaining ? ` ${remaining}` : ""} data-citation-source-id="${id}"${pages ? ` data-citation-pages="${escapeHtml(pages)}"` : ""}>[${citationNumberById.get(id)}${pageLabel}]</span>`;
  });
  return { html: body, footnotes, citationSources };
}

function orderedReferencedItems(values, kind, html, attributeName) {
  const normalized = normalizeSemanticItems(values, kind);
  const byId = new Map(normalized.map((item) => [item.id, item]));
  const ordered = [];
  const seen = new Set();
  const pattern = new RegExp(`\\b${attributeName}\\s*=\\s*["']([^"']+)["']`, "gi");
  for (const match of String(html || "").matchAll(pattern)) {
    const id = decodeHtmlEntities(match[1]);
    const item = byId.get(id);
    if (!item || seen.has(id)) continue;
    seen.add(id);
    ordered.push(item);
  }
  return ordered;
}

function referenceText(source) {
  const formatted = boundedSemanticText(source?.formattedText, 20_000);
  if (formatted) return formatted;
  const author = Array.isArray(source.authors) ? source.authors.map((value) => String(value || "").trim()).filter(Boolean).join("，") : source.author;
  const parts = [author, source.title || source.text, source.containerTitle, source.publisher, source.year].map((value) => String(value || "").trim()).filter(Boolean);
  if (source.url) parts.push(String(source.url).trim());
  else if (source.doi) parts.push(`DOI:${String(source.doi).trim()}`);
  return parts.join(". ") || source.text || source.id;
}

function citationTextWithPages(value, pages, citationKind) {
  const text = boundedSemanticText(value, 2_000);
  const locator = normalizeCitationPages(pages);
  if (!text) return "";
  if (!locator) return text;
  if (citationKind === "numeric") {
    return `${text}，第 ${locator} 页`;
  }
  const suffix = `，第 ${locator} 页`;
  return /[)）]$/.test(text)
    ? `${text.slice(0, -1)}${suffix}${text.slice(-1)}`
    : `${text}${suffix}`;
}

function applyFormattedInlineCitations(html, formatting) {
  if (!formatting?.citationsById) return String(html || "");
  return String(html || "").replace(
    /<span\b([^>]*\bdata-citation-source-id\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*)>[\s\S]*?<\/span>/gi,
    (full, attrs) => {
      const id = attributeValue(attrs, "data-citation-source-id");
      const base = formatting.citationsById[id];
      if (!base) return full;
      const pages = attributeValue(attrs, "data-citation-pages");
      const text = citationTextWithPages(
        base,
        pages,
        formatting.citationKind,
      );
      const rendered = formatting.citationKind === "numeric"
        ? `[${text}]`
        : text;
      return `<span${attrs}>${escapeHtml(rendered)}</span>`;
    },
  );
}

function citationSourcesWithFormatting(sources, formatting) {
  if (!formatting?.entriesById) return sources;
  return (Array.isArray(sources) ? sources : []).map((source) => ({
    ...source,
    formattedText: formatting.entriesById[source.id] || "",
  }));
}

function bibliographySourceOrder(sources, entryIds) {
  const values = Array.isArray(sources) ? sources : [];
  if (!Array.isArray(entryIds) || !entryIds.length) return values;
  const byId = new Map(values.map((source) => [source.id, source]));
  const ordered = entryIds.map((id) => byId.get(id)).filter(Boolean);
  const seen = new Set(ordered.map((source) => source.id));
  return [
    ...ordered,
    ...values.filter((source) => !seen.has(source.id)),
  ];
}

module.exports = {
  UUID_PATTERN, stableSemanticUuid, normalizedSemanticRawId, normalizeCitationPages,
  normalizeSemanticItems, semanticCitationHref, citationFromHref, mergeSemanticItems,
  canonicalizeSemantics, orderedReferencedItems, referenceText,
  applyFormattedInlineCitations, citationSourcesWithFormatting,
  bibliographySourceOrder,
};
