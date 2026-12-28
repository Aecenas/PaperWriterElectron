const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { preflightZipBuffer } = require("./document-storage.cjs");
const {
  DEFAULT_LIMITS, warning, sniffImageMime, extensionForMime, decodeImageDataUrl,
  boundedSemanticText,
} = require("./interchange-limits.cjs");
const {
  VOID_TAGS, escapeHtml, decodeHtmlEntities, decodeHtmlEntitiesOnce, parseAttributes,
  attributeValue, safeHref, stripDangerousContainers, orderedListStart,
  canonicalizeExportPageBreaks, htmlToPlainText, docxProfessionalNodePattern,
} = require("./interchange-html.cjs");
const {
  citationFromHref, mergeSemanticItems, canonicalizeSemantics, orderedReferencedItems,
  referenceText, applyFormattedInlineCitations, citationSourcesWithFormatting,
  bibliographySourceOrder,
} = require("./interchange-references.cjs");
const {
  professionalDocxFallbackHtml, collectDocxRenderedImageReplacements,
  applyDocxRenderedImageReplacements, buildDocxBuffer, readDocxSemanticMetadata,
  restoreDocxProfessionalContent, restoreDocxFootnoteReferences,
  stripGeneratedDocxFootnoteList,
} = require("./interchange-docx.cjs");
const {
  markdownToHtml, htmlToMarkdown,
} = require("./interchange-markdown.cjs");

const SUPPORTED_IMPORT_FORMATS = Object.freeze(["markdown", "html", "txt", "docx"]);
const SUPPORTED_EXPORT_FORMATS = Object.freeze(["markdown", "html", "txt", "docx"]);

const ALLOWED_TAGS = new Set([
  "a", "b", "blockquote", "br", "code", "del", "div", "em", "figcaption", "figure",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "li", "ol", "p", "pre",
  "s", "section", "span", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th",
  "thead", "tr", "u", "ul",
]);
const SAFE_DATA_ATTRIBUTES = new Set([
  "data-citation-pages", "data-citation-source-id", "data-document-id", "data-footnote-id", "data-footnote-ref",
  "data-footnotes", "data-reference-list", "data-references", "data-type",
  "data-code-language", "data-code-wrap", "data-latex", "data-equation-id", "data-equation-label",
  "data-equation-numbering", "data-diagram-id", "data-mermaid-source", "data-caption",
  "data-bookmark-id", "data-bookmark-label",
]);
const SAFE_DATA_TYPES = new Set([
  "paper-page-break", "paper-code", "inline-math", "block-math",
  "paper-equation-reference", "paper-mermaid",
  "paper-bookmark",
]);
const FORMAT_ALIASES = Object.freeze({ md: "markdown", markdown: "markdown", html: "html", htm: "html", txt: "txt", text: "txt", docx: "docx" });

function normalizeFormat(value) {
  const raw = String(value || "").trim().toLowerCase().replace(/^\./, "");
  return FORMAT_ALIASES[raw] || "";
}

function pathIsInside(rootPath, candidatePath, pathApi = path) {
  const relative = pathApi.relative(pathApi.resolve(rootPath), pathApi.resolve(candidatePath));
  return relative === "" || (!relative.startsWith(`..${pathApi.sep}`) && relative !== ".." && !pathApi.isAbsolute(relative));
}

async function readFileBounded(filePath, maximumBytes, fsApi = fs) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes <= 0) throw new Error("文件大小上限无效");
  if (typeof fsApi.open === "function") {
    const handle = await fsApi.open(filePath, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maximumBytes) throw new Error("文件不存在或超过安全大小上限");
      const buffer = Buffer.allocUnsafe(stat.size);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      return buffer.subarray(0, offset);
    } finally {
      await handle.close();
    }
  }
  const stat = await fsApi.stat(filePath);
  if (!stat.isFile() || stat.size > maximumBytes) throw new Error("文件不存在或超过安全大小上限");
  const buffer = await fsApi.readFile(filePath);
  if (buffer.length > maximumBytes) throw new Error("文件超过安全大小上限");
  return buffer;
}

function looksAbsoluteOnAnyPlatform(value) {
  const source = String(value || "");
  return path.isAbsolute(source) || path.win32.isAbsolute(source) || path.posix.isAbsolute(source) || /^\\\\/.test(source);
}

async function materializeImportedImage(sourceValue, {
  sourcePath,
  fsApi,
  pathApi,
  limits,
  budget,
  warnings,
}) {
  const source = decodeHtmlEntities(sourceValue).trim();
  if (!source) return "";
  if (/^data:/i.test(source)) {
    try {
      const decoded = decodeImageDataUrl(source, limits.maxAssetBytes);
      if (!decoded) throw new Error("仅支持安全的 PNG、JPEG、GIF、WebP 或 BMP 图片");
      budget.add(decoded.buffer.length);
      return `data:${decoded.mime};base64,${decoded.buffer.toString("base64")}`;
    } catch (error) {
      warnings.push(warning("asset-rejected", "已移除不安全或无效的内嵌图片。", error.message));
      return "";
    }
  }
  if (/^(?:https?:|file:|blob:|paperwriter-asset:)/i.test(source) || /^\/\//.test(source)) {
    warnings.push(warning("asset-rejected", "已移除非本地相对路径图片，导入不会下载远程资源。", source));
    return "";
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(source.split(/[?#]/, 1)[0]).replace(/\\/g, "/");
  } catch {
    warnings.push(warning("asset-rejected", "已移除路径编码无效的图片。", source));
    return "";
  }
  if (!sourcePath || decodedPath.includes(":") || looksAbsoluteOnAnyPlatform(decodedPath) || decodedPath.split("/").some((segment) => segment === "..")) {
    warnings.push(warning("asset-rejected", "已拒绝绝对路径或越界图片。", source));
    return "";
  }
  const sourceDirectory = pathApi.dirname(pathApi.resolve(sourcePath));
  const candidate = pathApi.resolve(sourceDirectory, decodedPath);
  if (!pathIsInside(sourceDirectory, candidate, pathApi)) {
    warnings.push(warning("asset-rejected", "已拒绝导入文件目录之外的图片。", source));
    return "";
  }
  try {
    const realRoot = typeof fsApi.realpath === "function" ? await fsApi.realpath(sourceDirectory) : sourceDirectory;
    const realCandidate = typeof fsApi.realpath === "function" ? await fsApi.realpath(candidate) : candidate;
    if (!pathIsInside(realRoot, realCandidate, pathApi)) throw new Error("图片通过符号链接指向导入目录之外");
    const buffer = await readFileBounded(realCandidate, limits.maxAssetBytes, fsApi);
    const mime = sniffImageMime(buffer);
    if (!mime || buffer.length > limits.maxAssetBytes) throw new Error("图片格式不受支持或内容与扩展名不符");
    budget.add(buffer.length);
    return `data:${mime};base64,${buffer.toString("base64")}`;
  } catch (error) {
    warnings.push(warning("asset-missing", "图片未导入，正文内容仍已保留。", `${source}: ${error.message}`));
    return "";
  }
}

function createAssetBudget(limits) {
  let bytes = 0;
  let entries = 0;
  return {
    add(size) {
      entries += 1;
      bytes += Number(size) || 0;
      if (entries > limits.maxAssetEntries) throw new Error("导入包含过多图片");
      if (bytes > limits.maxTotalAssetBytes) throw new Error("导入图片总量超过安全上限");
    },
    snapshot: () => ({ bytes, entries }),
  };
}

async function sanitizeHtml(html, { resolveImage, warnings = [], reportSanitization = false } = {}) {
  const normalizedInput = String(html || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  const source = stripDangerousContainers(normalizedInput);
  let removedUnsafeMarkup = source !== normalizedInput;
  const tokens = source.match(/<[^>]*>|[^<]+/g) || [];
  const output = [];
  for (const token of tokens) {
    if (!token.startsWith("<")) {
      output.push(token);
      continue;
    }
    const closing = /^<\s*\/\s*([a-z0-9-]+)/i.exec(token);
    if (closing) {
      const tag = closing[1].toLowerCase();
      if (ALLOWED_TAGS.has(tag) && !VOID_TAGS.has(tag)) output.push(`</${tag}>`);
      continue;
    }
    const opening = /^<\s*([a-z0-9-]+)([\s\S]*?)\/?\s*>$/i.exec(token);
    if (!opening) continue;
    const tag = opening[1].toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) continue;
    const safe = [];
    for (const attribute of parseAttributes(opening[2])) {
      const { name } = attribute;
      if (name.startsWith("on") || name === "style" || name === "class" || name === "id") {
        if (name.startsWith("on") || name === "style") removedUnsafeMarkup = true;
        continue;
      }
      if (name === "href" && tag === "a") {
        const href = safeHref(attribute.value);
        if (href) safe.push(`href="${escapeHtml(href)}"`);
        else if (attribute.value) removedUnsafeMarkup = true;
        continue;
      }
      if (name === "src" && tag === "img") continue;
      if ((name === "alt" || name === "title") && (tag === "img" || tag === "a")) safe.push(`${name}="${escapeHtml(attribute.value.slice(0, 1000))}"`);
      if ((name === "colspan" || name === "rowspan") && (tag === "td" || tag === "th")) {
        const amount = Math.min(100, Math.max(1, Number.parseInt(attribute.value, 10) || 1));
        safe.push(`${name}="${amount}"`);
      }
      if (name === "start" && tag === "ol") safe.push(`start="${orderedListStart(attribute.value)}"`);
      if (SAFE_DATA_ATTRIBUTES.has(name)) {
        const maximum = name === "data-reference-list"
          ? 2 * 1024 * 1024
          : (name === "data-mermaid-source" ? 40_000 : (name === "data-latex" ? 20_000 : 512));
        const value = decodeHtmlEntitiesOnce(String(attribute.value || "")).slice(0, maximum);
        if (name !== "data-type" || SAFE_DATA_TYPES.has(value)) safe.push(`${name}="${escapeHtml(value)}"`);
      }
    }
    if (tag === "img") {
      const rawSource = attributeValue(opening[2], "src");
      let resolved = "";
      try { resolved = typeof resolveImage === "function" ? await resolveImage(rawSource) : ""; } catch (error) {
        warnings.push(warning("asset-rejected", "图片处理失败，已从导入结果中移除。", error.message));
      }
      if (!resolved) continue;
      safe.push(`src="${escapeHtml(resolved)}"`);
    }
    output.push(`<${tag}${safe.length ? ` ${safe.join(" ")}` : ""}>`);
  }
  if (reportSanitization && removedUnsafeMarkup && !warnings.some((entry) => entry.code === "html-sanitized")) {
    warnings.push(warning("html-sanitized", "已移除外部文档中的样式或潜在可执行内容。"));
  }
  const sanitized = output.join("").trim();
  return sanitized || "<p></p>";
}

async function sanitizeImportedHtml(html, {
  sourcePath = "",
  fsApi = fs,
  pathApi = path,
  limits = DEFAULT_LIMITS,
  warnings = [],
} = {}) {
  const resolvedLimits = { ...DEFAULT_LIMITS, ...(limits || {}) };
  const budget = createAssetBudget(resolvedLimits);
  const sanitized = await sanitizeHtml(html, {
    warnings,
    reportSanitization: true,
    resolveImage: (source) => materializeImportedImage(source, {
      sourcePath, fsApi, pathApi, limits: resolvedLimits, budget, warnings,
    }),
  });
  return { html: sanitized, warnings, assets: budget.snapshot() };
}

async function sanitizeStoredHtml(html, warnings = []) {
  return sanitizeHtml(html, {
    warnings,
    resolveImage: async (sourceValue) => {
      const source = decodeHtmlEntities(sourceValue).trim();
      if (/^(?:paperwriter-asset:\/\/|assets\/)/i.test(source)) return source;
      if (/^data:/i.test(source)) return decodeImageDataUrl(source) ? source : "";
      warnings.push(warning("asset-rejected", "导出已忽略未暂存或远程图片。", source));
      return "";
    },
  });
}

function decodeTextBuffer(buffer, encoding = "utf8", iconvLite = null) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString("utf8");
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(bytes.length - 2);
    for (let index = 2; index + 1 < bytes.length; index += 2) { swapped[index - 2] = bytes[index + 1]; swapped[index - 1] = bytes[index]; }
    return swapped.toString("utf16le");
  }
  const normalized = String(encoding || "utf8").toLowerCase().replace(/[-_]/g, "");
  if (normalized === "utf8" || normalized === "utf") return bytes.toString("utf8");
  if (normalized === "utf16le" || normalized === "ucs2") return bytes.toString("utf16le");
  if (!iconvLite?.decode) throw new Error(`读取 ${encoding} 编码需要注入 iconv-lite`);
  return iconvLite.decode(bytes, encoding);
}

function textToHtml(text) {
  return String(text || "").replace(/\r\n?/g, "\n").split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`).join("\n") || "<p></p>";
}

function extractHtmlMetadata(html) {
  const source = String(html || "");
  const title = decodeHtmlEntities((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1] || "").replace(/<[^>]+>/g, "")).trim();
  const authorMeta = /<meta\b[^>]*\bname\s*=\s*["']author["'][^>]*>/i.exec(source)?.[0] || "";
  const citationStyleMeta = /<meta\b[^>]*\bname\s*=\s*["']jianjian:citation-style["'][^>]*>/i.exec(source)?.[0] || "";
  const citationLocaleMeta = /<meta\b[^>]*\bname\s*=\s*["']jianjian:citation-locale["'][^>]*>/i.exec(source)?.[0] || "";
  const styleId = decodeHtmlEntities(attributeValue(citationStyleMeta, "content")).trim().slice(0, 200);
  const locale = decodeHtmlEntities(attributeValue(citationLocaleMeta, "content")).trim().slice(0, 32);
  return {
    title: title.slice(0, 200),
    author: decodeHtmlEntities(attributeValue(authorMeta, "content")).trim().slice(0, 100),
    ...(styleId ? { citationStyle: { styleId, locale: /^(?:zh-CN|en-US)$/i.test(locale) ? locale : "zh-CN" } } : {}),
  };
}

function extractHtmlDocumentBody(html) {
  const source = String(html || "");
  return /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(source)?.[1]
    ?? /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(source)?.[1]
    ?? source;
}

function documentTitleFromPath(sourcePath, pathApi = path) {
  return sourcePath ? pathApi.basename(sourcePath, pathApi.extname(sourcePath)).slice(0, 200) : "导入的信笺";
}

function serializeReferenceSnapshot(sources, maximumBytes = 2 * 1024 * 1024) {
  const pieces = [];
  let bytes = 2;
  for (const source of Array.isArray(sources) ? sources : []) {
    const piece = JSON.stringify(source);
    const nextBytes = Buffer.byteLength(piece, "utf8") + (pieces.length ? 1 : 0);
    if (bytes + nextBytes > maximumBytes) break;
    pieces.push(piece);
    bytes += nextBytes;
  }
  return `[${pieces.join(",")}]`;
}

function appendSemanticHtml(
  html,
  document,
  {
    citationFormatting = null,
    includeFootnotes = true,
    includeReferences = true,
  } = {},
) {
  let result = String(html || "");
  const footnotes = orderedReferencedItems(document?.footnotes, "footnote", result, "data-footnote-id");
  const citedSources = orderedReferencedItems(document?.citationSources, "source", result, "data-citation-source-id");
  const sourceById = new Map(citedSources.map((item) => [item.id, item]));
  const formattedOrder = Array.isArray(citationFormatting?.entryIds)
    ? citationFormatting.entryIds.map((id) => sourceById.get(id)).filter(Boolean)
    : [];
  const sources = formattedOrder.length === citedSources.length
    ? formattedOrder
    : citedSources;
  if (includeFootnotes && footnotes.length && !/data-footnotes\b/i.test(result)) {
    result += `<section data-footnotes="true"><h2>脚注</h2><ol>${footnotes.map((item) => `<li data-footnote-id="${escapeHtml(item.id)}">${escapeHtml(item.text)}</li>`).join("")}</ol></section>`;
  }
  if (includeReferences && !/data-references\b|data-reference-list\b/i.test(result)) {
    const snapshot = escapeHtml(serializeReferenceSnapshot(sources));
    const formatted = Boolean(citationFormatting?.entriesById);
    const entries = formatted
      ? sources.map((item) => `<p data-citation-source-id="${escapeHtml(item.id)}">${escapeHtml(referenceText(item))}</p>`).join("")
      : `<ol>${sources.map((item) => `<li data-citation-source-id="${escapeHtml(item.id)}">${escapeHtml(referenceText(item))}</li>`).join("")}</ol>`;
    result += `<section data-references="true" data-reference-list="${snapshot}"><h2>参考文献</h2>${sources.length ? entries : "<p>暂无正文引用</p>"}</section>`;
  }
  return result;
}

function extractMammothFootnotes(html) {
  let body = String(html || "");
  const footnotes = [];
  const seen = new Set();
  const itemPattern = /<li\b([^>]*\bid\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/li>/gi;
  for (const match of body.matchAll(itemPattern)) {
    const id = /(?:^|-)footnote-(.+)$/i.exec(String(match[2] || "").trim())?.[1]?.slice(0, 128) || "";
    if (!id || seen.has(id)) continue;
    const withoutBacklink = match[3].replace(/<a\b[^>]*href\s*=\s*["']#?(?:[^"']*-)?footnote-ref-[^"']+["'][^>]*>[\s\S]*?<\/a>/gi, "");
    const text = htmlToPlainText(withoutBacklink);
    if (!text) continue;
    seen.add(id);
    footnotes.push({ id, text });
  }
  body = body.replace(/<sup\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>\s*<\/sup>/gi, (full, attrs, label) => {
    const href = decodeHtmlEntities(attributeValue(attrs, "href"));
    const reference = /(?:^|-)footnote-([^#?]+)$/i.exec(href.replace(/^#/, ""))?.[1];
    if (!reference || !seen.has(reference)) return full;
    return `<sup data-footnote-ref="${escapeHtml(reference)}">${escapeHtml(htmlToPlainText(label).replace(/^\[|\]$/g, "") || reference)}</sup>`;
  });
  body = body.replace(/<ol\b[^>]*>[\s\S]*?<\/ol>/gi, (list) => /\bid\s*=\s*["'](?:[^"']*-)?footnote-[^"']+["']/i.test(list) ? "" : list);
  return { html: body, footnotes };
}

function extractSemanticHtml(html) {
  let body = String(html || "");
  const footnotes = [];
  const citationSources = [];
  let bibliographyEnabled = false;
  body = body.replace(/<section\b(?=[^>]*data-footnotes(?:\s*=\s*["'][^"']*["'])?)[^>]*>([\s\S]*?)<\/section>/gi, (_section, content) => {
    for (const item of content.matchAll(/<li\b([^>]*data-footnote-id\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/li>/gi)) {
      const id = String(item[2] || "").trim().slice(0, 128);
      const text = htmlToPlainText(item[3]);
      if (id && text) footnotes.push({ id, text });
    }
    return "";
  });
  body = body.replace(/<section\b(?=[^>]*data-(?:references|reference-list)(?:\s*=\s*["'][^"']*["'])?)([^>]*)>([\s\S]*?)<\/section>/gi, (_section, attrs, content) => {
    bibliographyEnabled = true;
    const serialized = decodeHtmlEntities(attributeValue(attrs, "data-reference-list"));
    if (serialized) {
      try {
        const parsed = JSON.parse(serialized);
        if (Array.isArray(parsed)) {
          for (const entry of parsed.slice(0, 10000)) {
            if (!entry || typeof entry !== "object") continue;
            citationSources.push({ ...entry, id: entry.id || entry.sourceId || "", title: entry.title || entry.text || "" });
          }
        }
      } catch {
        // A malformed derived bibliography is ignored; visible list items below
        // are still recovered and normalized through the same safe path.
      }
    }
    for (const item of content.matchAll(/<(?:li|p)\b([^>]*data-citation-source-id\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/(?:li|p)>/gi)) {
      const id = String(item[2] || "").trim().slice(0, 128);
      const text = htmlToPlainText(item[3]).replace(/^\s*\[?\d+\]?\s*/, "");
      if (id && text) citationSources.push({ id, text, title: text });
    }
    return "";
  });
  return {
    html: body,
    footnotes,
    citationSources,
    bibliographyEnabled,
  };
}

function extractGeneratedReferenceList(html) {
  let body = String(html || "");
  const references = [];
  let present = false;
  body = body.replace(/<h[1-6]\b[^>]*>\s*参考文献\s*<\/h[1-6]>\s*(?:<ol\b[^>]*>([\s\S]*?)<\/ol>|<p\b[^>]*>\s*暂无正文引用\s*<\/p>)/gi, (_section, content = "") => {
    present = true;
    for (const item of content.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const text = htmlToPlainText(item[1]).replace(/^\s*\[?\d+\]?\s*/, "");
      if (text) references.push({ text, title: text });
    }
    return "";
  });
  return { html: body, references, present };
}

function rawCitationIdsInOrder(html) {
  const ids = [];
  const remember = (value) => {
    const id = boundedSemanticText(value, 128);
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const token of String(html || "").match(/<(?:span|a)\b[^>]*>/gi) || []) {
    const attrs = token.replace(/^<\w+\b|\/?\s*>$/g, "");
    const direct = attributeValue(attrs, "data-citation-source-id");
    if (direct) remember(direct);
    const citation = citationFromHref(attributeValue(attrs, "href"));
    if (citation) remember(citation.id);
  }
  return ids;
}

function semanticPlainText(html, document, bibliographyEnabled) {
  const sections = [htmlToPlainText(html)].filter(Boolean);
  const footnotes = orderedReferencedItems(document?.footnotes, "footnote", html, "data-footnote-id");
  if (footnotes.length) sections.push(`脚注\n${footnotes.map((item, index) => `${index + 1}. ${item.text}`).join("\n")}`);
  if (bibliographyEnabled) {
    const citedSources = orderedReferencedItems(document?.citationSources, "source", html, "data-citation-source-id");
    const sources = bibliographySourceOrder(
      citedSources,
      document?.citationEntryIds,
    );
    sections.push(`参考文献\n${sources.length ? sources.map((item, index) => (
      item.formattedText
        ? referenceText(item)
        : `[${index + 1}] ${referenceText(item)}`
    )).join("\n") : "暂无正文引用"}`);
  }
  return sections.join("\n\n");
}

function htmlDocument(title, author, body, citationStyle = {}) {
  const styleId = boundedSemanticText(citationStyle?.styleId, 200);
  const locale = /^(?:zh-CN|en-US)$/i.test(String(citationStyle?.locale || "")) ? citationStyle.locale : "zh-CN";
  return `<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(title)}</title>${author ? `\n<meta name="author" content="${escapeHtml(author)}">` : ""}${styleId ? `\n<meta name="jianjian:citation-style" content="${escapeHtml(styleId)}">\n<meta name="jianjian:citation-locale" content="${escapeHtml(locale)}">` : ""}\n<style>article{max-width:52rem;margin:2rem auto;padding:0 1rem;line-height:1.75;font-family:system-ui,"Segoe UI Emoji",sans-serif}pre{overflow:auto;padding:.75rem;background:#f5f5f5;border-radius:.35rem}.jianjian-math{font-family:Cambria Math,STIX Two Math,"Segoe UI Emoji",serif}.jianjian-math-preview{display:inline-flex;max-width:100%;vertical-align:middle}.jianjian-math-preview img,.jianjian-mermaid-preview img{display:block;max-width:100%;height:auto}.jianjian-equation{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1rem;align-items:center;margin:1rem 0}.jianjian-mermaid{border:1px solid #ddd;padding:1rem}.jianjian-mermaid-preview{display:flex;justify-content:center;max-width:100%;overflow:auto}.jianjian-caption{color:#666;text-align:center}</style>\n</head>\n<body>\n<article>\n${body}\n</article>\n</body>\n</html>\n`;
}

function htmlAttributesWithClass(attributes, className) {
  const existingClass = boundedSemanticText(attributeValue(attributes, "class"), 500);
  const classes = [...new Set(
    `${existingClass} ${className}`.split(/\s+/).filter(Boolean),
  )].join(" ");
  const withoutClass = String(attributes || "")
    .replace(/\s+\bclass\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  return `${withoutClass}${classes ? ` class="${escapeHtml(classes)}"` : ""}`;
}

function professionalHtmlPreviewImage(value, className) {
  const image = String(value || "")
    .replace(/\s+\btitle\s*=\s*(?:"JianjianProfessionalRender:[^"]*"|'JianjianProfessionalRender:[^']*')/gi, "")
    .replace(/^<img\b/i, `<img class="${escapeHtml(className)}"`);
  return /^<img\b/i.test(image) ? image : "";
}

function professionalHtmlFallbackHtml(html, renderedReplacements = new Map()) {
  let source = String(html || "");
  const equationNumbers = new Map();
  let nextEquationNumber = 0;
  for (const match of source.matchAll(/<div\b([^>]*\bdata-type=["']block-math["'][^>]*)>/gi)) {
    const id = boundedSemanticText(attributeValue(match[1], "data-equation-id"), 128).toLowerCase();
    if (!id || /^false$/i.test(attributeValue(match[1], "data-equation-numbering")) || equationNumbers.has(id)) continue;
    nextEquationNumber += 1;
    equationNumbers.set(id, nextEquationNumber);
  }
  let professionalIndex = 0;
  source = source.replace(docxProfessionalNodePattern(), (full, tag, attrs) => {
    const type = attributeValue(attrs, "data-type");
    const replacement = renderedReplacements.get(professionalIndex);
    professionalIndex += 1;
    if (type === "paper-code") return full;
    if (type === "paper-mermaid") {
      const mermaid = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-mermaid-source"));
      const caption = boundedSemanticText(decodeHtmlEntitiesOnce(attributeValue(attrs, "data-caption")), 512);
      const preview = professionalHtmlPreviewImage(replacement, "jianjian-mermaid-image")
        || `<pre><code>${escapeHtml(mermaid)}</code></pre>`;
      return `<figure${htmlAttributesWithClass(attrs, "jianjian-mermaid")}><div class="jianjian-mermaid-preview">${preview}</div>${caption ? `<figcaption class="jianjian-caption">${escapeHtml(caption)}</figcaption>` : ""}</figure>`;
    }
    if (type === "block-math") {
      const latex = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-latex"));
      const id = boundedSemanticText(attributeValue(attrs, "data-equation-id"), 128).toLowerCase();
      const number = equationNumbers.get(id);
      const preview = professionalHtmlPreviewImage(replacement, "jianjian-math-image")
        || `<code class="jianjian-math">${escapeHtml(latex)}</code>`;
      return `<div${htmlAttributesWithClass(attrs, "jianjian-equation")}><span class="jianjian-math-preview">${preview}</span>${number ? `<span>(${number})</span>` : ""}</div>`;
    }
    if (type === "inline-math") {
      const latex = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-latex"));
      const preview = professionalHtmlPreviewImage(replacement, "jianjian-math-image")
        || escapeHtml(latex);
      return `<span${htmlAttributesWithClass(attrs, "jianjian-math")}><span class="jianjian-math-preview">${preview}</span></span>`;
    }
    if (type === "paper-equation-reference") {
      const id = boundedSemanticText(attributeValue(attrs, "data-equation-id"), 128).toLowerCase();
      return `<span${attrs}>[公式 ${equationNumbers.get(id) || "已缺失"}]</span>`;
    }
    return full;
  });
  return source;
}

async function readExportAsset(source, resolveAsset, limits) {
  if (/^data:/i.test(source)) {
    const decoded = decodeImageDataUrl(source, limits.maxAssetBytes);
    if (!decoded) throw new Error("内嵌图片无效或格式不受支持");
    return decoded;
  }
  if (!/^(?:paperwriter-asset:\/\/|assets\/)/i.test(source) || typeof resolveAsset !== "function") throw new Error("图片未暂存或无法读取");
  const asset = await resolveAsset(source, { maxBytes: limits.maxAssetBytes });
  const buffer = Buffer.isBuffer(asset?.buffer) ? asset.buffer : Buffer.from(asset?.buffer || []);
  const mime = sniffImageMime(buffer);
  if (!mime || buffer.length > limits.maxAssetBytes) throw new Error("图片内容无效或超过安全大小上限");
  return { ...asset, buffer, mime };
}

async function collectExportAssets(html, {
  resolveAsset,
  limits,
  baseName,
  externalize,
  warnings,
}) {
  const sources = [...new Set([...String(html).matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map((match) => decodeHtmlEntities(match[1])))];
  const bySource = new Map();
  const byHash = new Map();
  const assets = [];
  let totalBytes = 0;
  for (const source of sources) {
    try {
      const asset = await readExportAsset(source, resolveAsset, limits);
      totalBytes += asset.buffer.length;
      if (totalBytes > limits.maxTotalAssetBytes || assets.length >= limits.maxAssetEntries) throw new Error("导出图片总量超过安全上限");
      const hash = createHash("sha256").update(asset.buffer).digest("hex");
      let stored = byHash.get(hash);
      if (!stored) {
        stored = externalize ? `${baseName}.assets/image-${hash.slice(0, 12)}${extensionForMime(asset.mime)}` : source;
        byHash.set(hash, stored);
        assets.push({ relativePath: stored, buffer: asset.buffer, mime: asset.mime, hash });
      }
      bySource.set(source, { ...asset, outputSource: stored });
    } catch (error) {
      warnings.push(warning("asset-export-failed", "图片无法导出，已保留其替代文字。", `${source}: ${error.message}`));
      bySource.set(source, null);
    }
  }
  const rewrittenHtml = String(html).replace(/<img\b([^>]*)>/gi, (full, attrs) => {
    const source = decodeHtmlEntities(attributeValue(attrs, "src"));
    const asset = bySource.get(source);
    if (!asset) return escapeHtml(attributeValue(attrs, "alt"));
    return full.replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, `src="${escapeHtml(asset.outputSource)}"`);
  });
  return { html: rewrittenHtml, assets: externalize ? assets : [], assetMap: bySource };
}

function createDocumentInterchange({
  fsApi = fs,
  pathApi = path,
  mammoth = null,
  docx = null,
  iconvLite = null,
  semanticHooks = {},
  limits = {},
  resolveAsset: defaultResolveAsset = null,
  formatCitations = null,
} = {}) {
  const resolvedLimits = { ...DEFAULT_LIMITS, ...(limits || {}) };

  async function importDocument({ format, sourcePath = "", buffer = null, encoding = "utf8", title = "", author = "" } = {}) {
    const resolvedFormat = normalizeFormat(format || pathApi.extname(sourcePath));
    if (!SUPPORTED_IMPORT_FORMATS.includes(resolvedFormat)) throw new Error("不支持的导入格式");
    const input = Buffer.isBuffer(buffer) ? buffer : await readFileBounded(pathApi.resolve(sourcePath), resolvedLimits.maxInputBytes, fsApi);
    if (input.length > resolvedLimits.maxInputBytes) throw new Error("导入文件超过安全大小上限");
    let rawHtml;
    let metadata = {};
    let footnotes = [];
    let citationSources = [];
    let bibliographyEnabled = false;
    const warnings = [];
    if (resolvedFormat === "docx") {
      if (!mammoth?.convertToHtml) throw new Error("DOCX 导入需要注入 mammoth");
      preflightZipBuffer(input, { limits: {
        maxArchiveBytes: resolvedLimits.maxInputBytes,
        maxEntries: resolvedLimits.maxDocxEntries,
        maxExpandedBytes: resolvedLimits.maxDocxExpandedBytes,
        maxArchiveRatio: resolvedLimits.maxDocxCompressionRatio,
      } });
      const embeddedSemantics = await readDocxSemanticMetadata(input);
      if (embeddedSemantics.citationStyle) metadata.citationStyle = embeddedSemantics.citationStyle;
      bibliographyEnabled = embeddedSemantics.bibliographyEnabled;
      if (embeddedSemantics.ommlCount) {
        warnings.push(warning(
          "docx-omml-unrecognized",
          `检测到 ${embeddedSemantics.ommlCount} 个 Word OMML 公式；当前版本不会把无法识别的 OMML 伪装成可编辑公式，已保留其余可读内容。`,
        ));
      }
      const options = {
        includeDefaultStyleMap: true,
        styleMap: [
          "p.Title => h1:fresh",
          "p[style-name='Jianjian Code'] => pre:fresh",
          "br[type='page'] => hr[data-type='paper-page-break']",
        ],
      };
      let convertedImageBytes = 0;
      let convertedImageEntries = 0;
      if (mammoth.images?.inline) options.convertImage = mammoth.images.inline(async (image) => {
        const base64 = await image.read("base64");
        const estimatedBytes = Math.floor(String(base64 || "").replace(/\s/g, "").length * 3 / 4);
        convertedImageEntries += 1;
        convertedImageBytes += estimatedBytes;
        if (estimatedBytes > resolvedLimits.maxAssetBytes) throw new Error("DOCX 内嵌图片超过安全大小上限");
        if (convertedImageEntries > resolvedLimits.maxAssetEntries || convertedImageBytes > resolvedLimits.maxTotalAssetBytes) {
          throw new Error("DOCX 内嵌图片数量或总量超过安全上限");
        }
        return { src: `data:${String(image.contentType || "").toLowerCase()};base64,${base64}` };
      });
      const converted = await mammoth.convertToHtml({ buffer: input }, options);
      rawHtml = String(converted?.value || "")
        .replace(/<hr\b(?=[^>]*data-type=["']paper-page-break["'])[^>]*\/?\s*>/gi, '<div data-type="paper-page-break"></div>')
        .replace(/<p>\s*(<div data-type="paper-page-break"><\/div>)\s*<\/p>/gi, "$1");
      if (embeddedSemantics.professionalContent.length) {
        rawHtml = restoreDocxProfessionalContent(rawHtml, embeddedSemantics.professionalContent, warnings);
      }
      if (embeddedSemantics.professionalContentTruncated) {
        warnings.push(warning(
          "professional-docx-metadata-truncated",
          "该 DOCX 的部分专业内容仅保留可读源码，无法全部恢复为结构化节点。",
        ));
      }
      if (embeddedSemantics.footnoteReferences.length) {
        rawHtml = restoreDocxFootnoteReferences(rawHtml, embeddedSemantics.footnoteReferences);
      }
      const extractedFootnotes = extractMammothFootnotes(rawHtml);
      rawHtml = extractedFootnotes.html;
      footnotes = mergeSemanticItems(embeddedSemantics.footnotes, extractedFootnotes.footnotes);
      if (embeddedSemantics.footnotes.length) rawHtml = stripGeneratedDocxFootnoteList(rawHtml);
      const semantic = extractSemanticHtml(rawHtml);
      rawHtml = semantic.html;
      footnotes = mergeSemanticItems(footnotes, semantic.footnotes);
      citationSources = mergeSemanticItems(embeddedSemantics.citationSources, semantic.citationSources);
      bibliographyEnabled = bibliographyEnabled || semantic.bibliographyEnabled;
      const citationIds = rawCitationIdsInOrder(rawHtml);
      const generatedReferences = extractGeneratedReferenceList(rawHtml);
      if (bibliographyEnabled && generatedReferences.present) {
        rawHtml = generatedReferences.html;
        citationSources = mergeSemanticItems(citationSources, generatedReferences.references.map((entry, index) => ({ ...entry, id: citationIds[index] || "" })));
      }
      for (const message of converted?.messages || []) warnings.push(warning("docx-conversion", String(message?.message || message || "DOCX 中有内容已降级。"), message?.type || ""));
    } else {
      if (input.length > resolvedLimits.maxTextBytes) throw new Error("导入文本超过安全大小上限");
      const text = decodeTextBuffer(input, encoding, iconvLite);
      if (resolvedFormat === "markdown") {
        const converted = markdownToHtml(text);
        rawHtml = converted.html;
        footnotes = converted.footnotes;
        citationSources = converted.citationSources;
        bibliographyEnabled = converted.bibliographyEnabled;
      }
      else if (resolvedFormat === "html") {
        metadata = extractHtmlMetadata(text);
        const semantic = extractSemanticHtml(extractHtmlDocumentBody(text));
        rawHtml = semantic.html;
        footnotes = semantic.footnotes;
        citationSources = semantic.citationSources;
        bibliographyEnabled = semantic.bibliographyEnabled;
      }
      else rawHtml = textToHtml(text);
    }
    let sanitized = await sanitizeImportedHtml(rawHtml, { sourcePath, fsApi, pathApi, limits: resolvedLimits, warnings });
    let canonical = canonicalizeSemantics(sanitized.html, footnotes, citationSources);
    let document = {
      title: String(title || metadata.title || documentTitleFromPath(sourcePath, pathApi)).trim().slice(0, 200) || "导入的信笺",
      author: String(author || metadata.author || "").trim().slice(0, 100),
      html: canonical.html,
      footnotes: canonical.footnotes,
      citationSources: canonical.citationSources,
      ...(metadata.citationStyle ? { citationStyle: metadata.citationStyle } : {}),
    };
    if (typeof semanticHooks.afterImport === "function") {
      const extension = await semanticHooks.afterImport({ format: resolvedFormat, sourcePath, document: { ...document }, warnings: [...warnings] });
      if (extension && typeof extension === "object") {
        if (typeof extension.html === "string") sanitized = await sanitizeImportedHtml(extension.html, { sourcePath, fsApi, pathApi, limits: resolvedLimits, warnings });
        canonical = canonicalizeSemantics(
          sanitized.html,
          extension.footnotes ?? document.footnotes,
          extension.citationSources ?? document.citationSources,
        );
        document = {
          ...document,
          ...extension,
          html: canonical.html,
          footnotes: canonical.footnotes,
          citationSources: canonical.citationSources,
        };
      }
    }
    if (bibliographyEnabled && !/\bdata-reference-list\b/i.test(document.html)) {
      document.html = `${document.html}<section data-reference-list="[]"></section>`;
    }
    return { format: resolvedFormat, document, warnings, assets: sanitized.assets };
  }

  async function exportDocument({
    format,
    document = {},
    targetPath = "",
    baseName = "",
    renderedHtml = "",
    resolveAsset = defaultResolveAsset,
  } = {}) {
    const resolvedFormat = normalizeFormat(format || pathApi.extname(targetPath));
    if (!SUPPORTED_EXPORT_FORMATS.includes(resolvedFormat)) throw new Error("不支持的导出格式");
    const warnings = [];
    if (Buffer.byteLength(String(document.html || ""), "utf8") > resolvedLimits.maxTextBytes) throw new Error("导出正文超过安全大小上限");
    let body = await sanitizeStoredHtml(document.html || "<p></p>", warnings);
    if (typeof semanticHooks.beforeExport === "function") {
      const extension = await semanticHooks.beforeExport({ format: resolvedFormat, document: { ...document }, html: body, warnings: [...warnings] });
      if (typeof extension === "string") body = await sanitizeStoredHtml(extension, warnings);
      else if (typeof extension?.html === "string") body = await sanitizeStoredHtml(extension.html, warnings);
    }
    const extracted = extractSemanticHtml(body);
    const bibliographyEnabled = Boolean(extracted.bibliographyEnabled);
    const canonical = canonicalizeSemantics(
      extracted.html,
      mergeSemanticItems(document.footnotes, extracted.footnotes),
      mergeSemanticItems(document.citationSources, extracted.citationSources),
    );
    body = canonicalizeExportPageBreaks(canonical.html);
    let citationFormatting = null;
    let semanticDocument = {
      ...document,
      footnotes: canonical.footnotes,
      citationSources: canonical.citationSources,
    };
    if (typeof formatCitations === "function") {
      const citedSources = orderedReferencedItems(
        semanticDocument.citationSources,
        "source",
        body,
        "data-citation-source-id",
      );
      if (citedSources.length) {
        try {
          citationFormatting = await formatCitations({
            sources: citedSources,
            styleId: semanticDocument.citationStyle?.styleId,
            locale: semanticDocument.citationStyle?.locale,
            customStyle: semanticDocument.citationStyle?.customStyle,
          });
          body = applyFormattedInlineCitations(body, citationFormatting);
          semanticDocument = {
            ...semanticDocument,
            citationSources: citationSourcesWithFormatting(
              semanticDocument.citationSources,
              citationFormatting,
            ),
            citationEntryIds: citationFormatting.entryIds,
          };
        } catch (error) {
          warnings.push(warning(
            "citation-style-fallback",
            "引用样式排版失败，已使用安全的基础文本格式导出。",
            boundedSemanticText(error?.message || error, 500),
          ));
        }
      }
    }
    const safeBase = String(baseName || (targetPath ? pathApi.basename(targetPath, pathApi.extname(targetPath)) : document.title) || "未命名信笺")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().slice(0, 100) || "未命名信笺";
    const semanticBody = appendSemanticHtml(body, semanticDocument, {
      citationFormatting,
      includeReferences: bibliographyEnabled,
    });
    const renderedReplacements = ["docx", "html"].includes(resolvedFormat)
      ? collectDocxRenderedImageReplacements(
        renderedHtml,
        body,
        resolvedLimits,
        warnings,
        resolvedFormat,
      )
      : new Map();
    if (resolvedFormat === "txt") {
      if (/<img\b/i.test(body)) warnings.push(warning("format-loss", "TXT 不支持图片，已仅保留替代文字。"));
      if (/\bdata-type=["'](?:paper-code|inline-math|block-math|paper-equation-reference|paper-mermaid)["']/i.test(body)) {
        warnings.push(warning(
          "professional-txt-structure-loss",
          "TXT 已保留代码、公式与 Mermaid 源码，但不保留语言设置、编号关系和图注等结构化属性。",
        ));
      }
      return { format: resolvedFormat, mime: "text/plain; charset=utf-8", extension: ".txt", buffer: Buffer.from(semanticPlainText(body, semanticDocument, bibliographyEnabled), "utf8"), assets: [], warnings };
    }
    if (resolvedFormat === "docx") {
      const visualBody = applyDocxRenderedImageReplacements(body, renderedReplacements);
      const docxBody = appendSemanticHtml(
        professionalDocxFallbackHtml(visualBody, warnings, body),
        semanticDocument,
        {
          citationFormatting,
          includeFootnotes: true,
          includeReferences: bibliographyEnabled,
        },
      );
      const collected = await collectExportAssets(docxBody, { resolveAsset, limits: resolvedLimits, baseName: safeBase, externalize: false, warnings });
      const buffer = await buildDocxBuffer(collected.html, semanticDocument, docx, collected.assetMap, semanticBody, warnings);
      const output = Buffer.from(buffer);
      if (output.length > resolvedLimits.maxInputBytes) throw new Error("DOCX 导出结果超过安全大小上限");
      return { format: resolvedFormat, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: ".docx", buffer: output, assets: [], warnings };
    }
    const collected = await collectExportAssets(
      resolvedFormat === "html"
        ? professionalHtmlFallbackHtml(semanticBody, renderedReplacements)
        : body,
      {
        resolveAsset,
        limits: resolvedLimits,
        baseName: safeBase,
        externalize: true,
        warnings,
      },
    );
    if (resolvedFormat === "markdown") {
      return { format: resolvedFormat, mime: "text/markdown; charset=utf-8", extension: ".md", buffer: Buffer.from(`${htmlToMarkdown(collected.html, semanticDocument, { includeReferences: bibliographyEnabled })}\n`, "utf8"), assets: collected.assets, warnings };
    }
    const output = htmlDocument(document.title || safeBase, document.author || "", collected.html, document.citationStyle);
    return { format: resolvedFormat, mime: "text/html; charset=utf-8", extension: ".html", buffer: Buffer.from(output, "utf8"), assets: collected.assets, warnings };
  }

  return { exportDocument, importDocument };
}

module.exports = {
  DEFAULT_LIMITS,
  SUPPORTED_EXPORT_FORMATS,
  SUPPORTED_IMPORT_FORMATS,
  createDocumentInterchange,
  decodeImageDataUrl,
  decodeTextBuffer,
  escapeHtml,
  htmlToMarkdown,
  htmlToPlainText,
  markdownToHtml,
  normalizeFormat,
  pathIsInside,
  sanitizeImportedHtml,
  sniffImageMime,
};
