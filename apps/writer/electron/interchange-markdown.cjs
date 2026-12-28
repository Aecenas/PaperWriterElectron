const {
  MAX_CODE_SOURCE_CHARS, boundedSemanticText,
} = require("./interchange-limits.cjs");
const {
  escapeHtml, decodeHtmlEntities, decodeHtmlEntitiesOnce, decodeUriComponentSafe,
  normalizeCodeLanguage, attributeValue, canonicalizeExportPageBreaks,
  htmlToPlainText, professionalFragmentText,
} = require("./interchange-html.cjs");
const {
  UUID_PATTERN, stableSemanticUuid, normalizeCitationPages, normalizeSemanticItems,
  citationFromHref, orderedReferencedItems, referenceText, bibliographySourceOrder,
} = require("./interchange-references.cjs");

function markdownFenceFor(source) {
  let longest = 0;
  for (const match of String(source || "").matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

function professionalMarkdownMetadata(kind, payload = {}) {
  const safeKind = ["code", "equation", "mermaid"].includes(kind) ? kind : "";
  if (!safeKind) return "";
  const encoded = JSON.stringify(payload).replace(/[<>&-]/g, (character) => (
    `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
  ));
  return `<!-- jianjian:${safeKind} ${encoded} -->`;
}

function parseProfessionalMarkdownMetadata(line) {
  const match = /^\s*<!--\s*jianjian:(code|equation|mermaid)\s+(\{[\s\S]{0,4096}\})\s*-->\s*$/i.exec(String(line || ""));
  if (!match) return null;
  try {
    const value = JSON.parse(match[2]);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return { kind: match[1].toLowerCase(), value };
  } catch {
    return null;
  }
}

function markdownInline(value) {
  const placeholders = [];
  const hold = (html) => `\u0000${placeholders.push(html) - 1}\u0000`;
  let text = String(value || "")
    .replace(/`([^`]+)`/g, (_match, code) => hold(`<code>${escapeHtml(code)}</code>`))
    .replace(/(?<!\\)\$([^$\n]{1,20000})\$/g, (_match, latex) => hold(`<span data-type="inline-math" data-latex="${escapeHtml(latex)}"></span>`))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+["']([^"']*)["'])?\)/g, (_match, alt, src, title) => hold(`<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${title ? ` title="${escapeHtml(title)}"` : ""}>`))
    .replace(/\[(\d+)\]\((#jianjian-citation=[^)\s]+)\)/gi, (_match, number, href) => {
      const citation = citationFromHref(href);
      if (!citation) return _match;
      return hold(`<span data-citation-source-id="${escapeHtml(citation.id)}"${citation.pages ? ` data-citation-pages="${escapeHtml(citation.pages)}"` : ""}>[${escapeHtml(number)}]</span>`);
    })
    .replace(/\[公式\]\(#jianjian-equation=([^)]+)\)/gi, (_match, id) => {
      const equationId = decodeUriComponentSafe(id).trim().toLowerCase();
      return hold(UUID_PATTERN.test(equationId)
        ? `<span data-type="paper-equation-reference" data-equation-id="${equationId}"></span>`
        : '<span data-type="paper-equation-reference" data-equation-id=""></span>');
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label, href) => hold(`<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`))
    .replace(/\[\^([a-z0-9_-]+)\]/gi, (_match, id) => hold(`<sup data-footnote-ref="${escapeHtml(id)}">${escapeHtml(id)}</sup>`))
    .replace(
      /\[@([a-z0-9_.:+/-]+)(?:,\s*(?:p{1,2}\.?\s*)?([^\]]{1,128}))?\]/gi,
      (_match, id, rawPages) => {
        const pages = normalizeCitationPages(rawPages);
        return hold(`<span data-citation-source-id="${escapeHtml(id)}"${pages ? ` data-citation-pages="${escapeHtml(pages)}"` : ""}>[${escapeHtml(id)}]</span>`);
      },
    );
  text = escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>");
  return text.replace(/\u0000(\d+)\u0000/g, (_match, index) => placeholders[Number(index)] || "");
}

function markdownToHtml(markdown) {
  const lines = String(markdown || "").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").split("\n");
  const footnotes = [];
  const referenceTexts = [];
  const bodyLines = [];
  let bibliographyEnabled = false;
  let inReferences = false;
  for (const line of lines) {
    const footnote = /^\[\^([a-z0-9_-]+)\]:\s*(.*)$/i.exec(line);
    if (footnote) footnotes.push({ id: footnote[1], text: footnote[2] });
    else if (/^\s*<!--\s*jianjian:auto-bibliography\s*-->\s*$/i.test(line)) bibliographyEnabled = true;
    else if (bibliographyEnabled && /^#{1,6}\s+参考文献\s*$/i.test(line)) inReferences = true;
    else if (inReferences) {
      const reference = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (reference) referenceTexts.push(boundedSemanticText(reference[1]));
      else if (/^\s*暂无正文引用\s*$/.test(line)) continue;
      else if (line.trim() && /^#{1,6}\s+/.test(line)) { inReferences = false; bodyLines.push(line); }
      else if (line.trim() && !referenceTexts.length) { inReferences = false; bodyLines.push(line); }
    } else bodyLines.push(line);
  }
  const output = [];
  let paragraph = [];
  let list = "";
  let inCode = false;
  let code = [];
  let codeLanguage = "plaintext";
  let codeMetadata = null;
  let codeFenceLength = 3;
  let inBlockMath = false;
  let blockMath = [];
  let blockMathMetadata = null;
  let pendingMetadata = null;
  let professionalOrdinal = 0;
  const usedProfessionalIds = new Set();
  const flushParagraph = () => {
    if (!paragraph.length) return;
    output.push(`<p>${markdownInline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (list) output.push(`</${list}>`);
    list = "";
  };
  const nextProfessionalId = (kind, source, candidate) => {
    const normalized = boundedSemanticText(candidate, 128).toLowerCase();
    professionalOrdinal += 1;
    const seed = `${professionalOrdinal}:${source}`;
    let result = UUID_PATTERN.test(normalized)
      ? normalized
      : stableSemanticUuid(kind, seed);
    let attempt = 0;
    while (usedProfessionalIds.has(`${kind}:${result}`)) {
      result = stableSemanticUuid(kind, seed, ++attempt);
    }
    usedProfessionalIds.add(`${kind}:${result}`);
    return result;
  };
  const closeBlockMath = () => {
    const latex = blockMath.join("\n").slice(0, 20_000);
    const metadata = blockMathMetadata?.kind === "equation" ? blockMathMetadata.value : {};
    const equationId = nextProfessionalId("equation", latex, metadata.id);
    const label = boundedSemanticText(metadata.label, 512);
    const numbering = metadata.numbering !== false;
    output.push(`<div data-type="block-math" data-latex="${escapeHtml(latex)}" data-equation-id="${equationId}" data-equation-label="${escapeHtml(label)}" data-equation-numbering="${numbering}"></div>`);
    blockMath = [];
    blockMathMetadata = null;
  };
  const closeCode = () => {
    const joinedSource = code.join("\n");
    const source = codeLanguage === "mermaid"
      ? joinedSource.slice(0, 40_000)
      : joinedSource;
    if (codeLanguage === "mermaid") {
      const metadata = codeMetadata?.kind === "mermaid" ? codeMetadata.value : {};
      const diagramId = nextProfessionalId("mermaid", source, metadata.id);
      const caption = boundedSemanticText(metadata.caption, 512);
      output.push(`<figure data-type="paper-mermaid" data-diagram-id="${diagramId}" data-mermaid-source="${escapeHtml(source)}" data-caption="${escapeHtml(caption)}"><pre>${escapeHtml(source)}</pre></figure>`);
    } else {
      const metadata = codeMetadata?.kind === "code" ? codeMetadata.value : {};
      output.push(`<pre data-type="paper-code" data-code-language="${escapeHtml(codeLanguage)}" data-code-wrap="${metadata.wrap === true}"><code class="language-${escapeHtml(codeLanguage)}">${escapeHtml(source)}</code></pre>`);
    }
    code = [];
    codeLanguage = "plaintext";
    codeMetadata = null;
    codeFenceLength = 3;
  };
  for (let index = 0; index < bodyLines.length; index += 1) {
    const line = bodyLines[index];
    const fence = /^\s*(`{3,})\s*([a-z0-9_+.-]*)\s*$/i.exec(line);
    const mathDelimiter = /^\s*\$\$\s*$/.test(line);
    if (inCode) {
      if (new RegExp(`^\\s*\`{${codeFenceLength},}\\s*$`).test(line)) {
        closeCode();
        inCode = false;
      } else {
        code.push(line);
      }
      continue;
    }
    if (inBlockMath) {
      if (mathDelimiter) {
        closeBlockMath();
        inBlockMath = false;
      } else {
        blockMath.push(line);
      }
      continue;
    }
    const metadata = parseProfessionalMarkdownMetadata(line);
    if (metadata) {
      flushParagraph(); closeList();
      pendingMetadata = metadata;
      continue;
    }
    if (mathDelimiter) {
      flushParagraph(); closeList();
      blockMathMetadata = pendingMetadata?.kind === "equation" ? pendingMetadata : null;
      pendingMetadata = null;
      inBlockMath = true;
      continue;
    }
    if (fence) {
      flushParagraph(); closeList();
      codeFenceLength = fence[1].length;
      codeLanguage = normalizeCodeLanguage(fence[2]);
      codeMetadata = pendingMetadata;
      pendingMetadata = null;
      inCode = true;
      continue;
    }
    if (line.trim()) pendingMetadata = null;
    const tableDivider = bodyLines[index + 1] && /^\s*\|?\s*:?-{3,}/.test(bodyLines[index + 1]) && line.includes("|");
    if (tableDivider) {
      flushParagraph(); closeList();
      const rows = [line];
      index += 2;
      while (index < bodyLines.length && bodyLines[index].includes("|") && bodyLines[index].trim()) rows.push(bodyLines[index++]);
      index -= 1;
      output.push("<table><thead><tr>" + rows[0].replace(/^\||\|$/g, "").split("|").map((cell) => `<th>${markdownInline(cell.trim())}</th>`).join("") + "</tr></thead><tbody>");
      for (const row of rows.slice(1)) output.push("<tr>" + row.replace(/^\||\|$/g, "").split("|").map((cell) => `<td>${markdownInline(cell.trim())}</td>`).join("") + "</tr>");
      output.push("</tbody></table>");
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) { flushParagraph(); closeList(); output.push(`<h${heading[1].length}>${markdownInline(heading[2])}</h${heading[1].length}>`); continue; }
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { flushParagraph(); closeList(); output.push("<hr>"); continue; }
    const item = /^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/.exec(line);
    if (item) {
      flushParagraph();
      const nextList = item[2] ? "ol" : "ul";
      if (list !== nextList) { closeList(); list = nextList; output.push(`<${list}>`); }
      output.push(`<li>${markdownInline(item[3])}</li>`);
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) { flushParagraph(); closeList(); output.push(`<blockquote>${markdownInline(quote[1])}</blockquote>`); continue; }
    if (/^\s*</.test(line)) { flushParagraph(); closeList(); output.push(line); continue; }
    if (!line.trim()) { flushParagraph(); closeList(); continue; }
    paragraph.push(line.trim());
  }
  if (inCode) closeCode();
  if (inBlockMath) closeBlockMath();
  flushParagraph(); closeList();
  const html = output.join("\n") || "<p></p>";
  const citationIds = [];
  for (const match of html.matchAll(/\bdata-citation-source-id\s*=\s*["']([^"']+)["']/gi)) {
    const id = decodeHtmlEntities(match[1]).slice(0, 128);
    if (id && !citationIds.includes(id)) citationIds.push(id);
  }
  const citationSources = referenceTexts.map((text, index) => ({ id: citationIds[index] || `reference-${index + 1}`, text, title: text }));
  return { html, footnotes, citationSources, bibliographyEnabled };
}

function convertTableToMarkdown(tableHtml) {
  const rows = [...String(tableHtml).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...row[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)].map((cell) => htmlToPlainText(cell[1]).replace(/\|/g, "\\|").replace(/\n/g, " "))
  ).filter((row) => row.length);
  if (!rows.length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const normalized = rows.map((row) => [...row, ...Array(Math.max(0, width - row.length)).fill("")]);
  return `| ${normalized[0].join(" | ")} |\n| ${Array(width).fill("---").join(" | ")} |\n${normalized.slice(1).map((row) => `| ${row.join(" | ")} |`).join("\n")}`;
}

function htmlToMarkdown(html, document = {}, options = {}) {
  const placeholders = [];
  const hold = (value) => `\u0000${placeholders.push(value) - 1}\u0000`;
  let source = canonicalizeExportPageBreaks(html);
  const citationNumbers = new Map();
  const citationById = new Map(
    normalizeSemanticItems(document.citationSources, "source")
      .map((source) => [source.id, source]),
  );
  const equationIds = new Map();
  let equationOrdinal = 0;
  let mermaidOrdinal = 0;
  source = source.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (table) => hold(convertTableToMarkdown(table)));
  source = source.replace(/<figure\b([^>]*\bdata-type=["']paper-mermaid["'][^>]*)>[\s\S]*?<\/figure>/gi, (_match, attrs) => {
    const mermaid = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-mermaid-source"));
    const rawId = boundedSemanticText(attributeValue(attrs, "data-diagram-id"), 128).toLowerCase();
    mermaidOrdinal += 1;
    const id = UUID_PATTERN.test(rawId) ? rawId : stableSemanticUuid("mermaid", `${mermaidOrdinal}:${mermaid}`);
    const caption = boundedSemanticText(decodeHtmlEntitiesOnce(attributeValue(attrs, "data-caption")), 512);
    const metadata = professionalMarkdownMetadata("mermaid", { id, ...(caption ? { caption } : {}) });
    const fence = markdownFenceFor(mermaid);
    return hold(`\n\n${metadata}\n${fence}mermaid\n${mermaid}\n${fence}\n\n`);
  });
  source = source.replace(/<div\b([^>]*\bdata-type=["']block-math["'][^>]*)>[\s\S]*?<\/div>/gi, (_match, attrs) => {
    const latex = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-latex"));
    const rawId = boundedSemanticText(attributeValue(attrs, "data-equation-id"), 128).toLowerCase();
    equationOrdinal += 1;
    const id = UUID_PATTERN.test(rawId) ? rawId : stableSemanticUuid("equation", `${equationOrdinal}:${latex}`);
    if (rawId) equationIds.set(rawId, id);
    const label = boundedSemanticText(decodeHtmlEntitiesOnce(attributeValue(attrs, "data-equation-label")), 512);
    const numbering = !/^false$/i.test(attributeValue(attrs, "data-equation-numbering"));
    const metadata = professionalMarkdownMetadata("equation", { id, ...(label ? { label } : {}), numbering });
    return hold(`\n\n${metadata}\n$$\n${latex}\n$$\n\n`);
  });
  source = source.replace(/<span\b([^>]*\bdata-type=["']inline-math["'][^>]*)>[\s\S]*?<\/span>/gi, (_match, attrs) => {
    const latex = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-latex")).replace(/\$/g, "\\$");
    return hold(`$${latex}$`);
  });
  source = source.replace(/<span\b([^>]*\bdata-type=["']paper-equation-reference["'][^>]*)>[\s\S]*?<\/span>/gi, (_match, attrs) => {
    const rawEquationId = boundedSemanticText(attributeValue(attrs, "data-equation-id"), 128).toLowerCase();
    const equationId = UUID_PATTERN.test(rawEquationId) ? rawEquationId : (equationIds.get(rawEquationId) || "");
    return hold(equationId ? `[公式](#jianjian-equation=${encodeURIComponent(equationId)})` : "[公式（已缺失）]");
  });
  source = source.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi, (_match, attrs, code) => {
    const language = normalizeCodeLanguage(attributeValue(attrs, "data-code-language"));
    const wrap = /^true$/i.test(attributeValue(attrs, "data-code-wrap"));
    const metadata = professionalMarkdownMetadata("code", { wrap });
    const codeText = professionalFragmentText(code, MAX_CODE_SOURCE_CHARS);
    const fence = markdownFenceFor(codeText);
    return hold(`\n\n${metadata}\n${fence}${language}\n${codeText}\n${fence}\n\n`);
  });
  source = source.replace(/<(?:div|hr)\b[^>]*data-type=["']paper-page-break["'][^>]*>(?:\s*<\/div>)?/gi, () => hold('\n\n<div data-type="paper-page-break"></div>\n\n'));
  source = source.replace(/<(ol|ul)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_match, kind, inner) => {
    const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((item) => htmlToPlainText(item[1]));
    return hold(`\n${items.map((item, index) => `${kind.toLowerCase() === "ol" ? `${index + 1}.` : "-"} ${item}`).join("\n")}\n`);
  });
  source = source.replace(/<img\b([^>]*)>/gi, (_match, attrs) => hold(`![${attributeValue(attrs, "alt").replace(/]/g, "\\]")}](${attributeValue(attrs, "src")})`));
  source = source.replace(/<span\b([^>]*\bdata-citation-source-id\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*)>[\s\S]*?<\/span>/gi, (_match, attrs) => {
    const id = attributeValue(attrs, "data-citation-source-id");
    const pages = attributeValue(attrs, "data-citation-pages");
    if (!citationNumbers.has(id)) citationNumbers.set(id, citationNumbers.size + 1);
    const citationKey = boundedSemanticText(
      citationById.get(id)?.citationKey,
      200,
    ).replace(/[^a-zA-Z0-9_.:+/-]/g, "-") || id;
    return hold(`[@${citationKey}${pages ? `, p. ${normalizeCitationPages(pages)}` : ""}]`);
  });
  source = source.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attrs, label) => hold(`[${htmlToPlainText(label)}](${attributeValue(attrs, "href")})`));
  source = source.replace(/<sup\b([^>]*)>[\s\S]*?<\/sup>/gi, (full, attrs) => {
    const explicitId = attributeValue(attrs, "data-footnote-id");
    const legacyId = attributeValue(attrs, "data-footnote-ref");
    const id = explicitId || (!/^(?:true|false)$/i.test(legacyId) ? legacyId : "");
    return id ? hold(`[^${id}]`) : full;
  });
  source = source.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**")
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*")
    .replace(/<(s|del)\b[^>]*>([\s\S]*?)<\/\1>/gi, "~~$2~~")
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level, value) => `\n\n${"#".repeat(Number(level))} ${htmlToPlainText(value)}\n\n`)
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_match, value) => `\n\n> ${htmlToPlainText(value).replace(/\n/g, "\n> ")}\n\n`)
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_match, value) => `\n- ${htmlToPlainText(value)}`)
    .replace(/<br\s*\/?>/gi, "  \n")
    .replace(/<hr\b[^>]*>/gi, "\n\n---\n\n")
    .replace(/<\/(?:p|div|figure|figcaption|section)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "");
  source = decodeHtmlEntities(source).replace(/\u0000(\d+)\u0000/g, (_match, index) => placeholders[Number(index)] || "")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const footnotes = orderedReferencedItems(document.footnotes, "footnote", html, "data-footnote-id");
  if (footnotes.length) source += `\n\n${footnotes.map((item) => `[^${item.id}]: ${item.text.replace(/\n/g, " ")}`).join("\n")}`;
  const references = bibliographySourceOrder(
    orderedReferencedItems(
      document.citationSources,
      "source",
      html,
      "data-citation-source-id",
    ),
    document.citationEntryIds,
  );
  const includeReferenceSection = options.includeReferences === undefined ? references.length > 0 : Boolean(options.includeReferences);
  if (includeReferenceSection) source += `\n\n<!-- jianjian:auto-bibliography -->\n\n## 参考文献\n\n${references.length ? references.map((item, index) => (
    item.formattedText
      ? referenceText(item)
      : `${index + 1}. ${referenceText(item)}`
  )).join("\n") : "暂无正文引用"}`;
  return source;
}

module.exports = {
  markdownToHtml, htmlToMarkdown,
};
