const {
  VOID_TAGS, decodeHtmlEntities, decodeHtmlEntitiesOnce, attributeValue, safeHref,
  orderedListStart,
} = require("./interchange-html.cjs");

const DOCX_PROFESSIONAL_RENDER_MARKER = /^JianjianProfessionalRender:(\d{1,6}):(inlineMath|blockMath|mermaid)$/;

function parseDocxProfessionalRenderMarker(value) {
  const match = DOCX_PROFESSIONAL_RENDER_MARKER.exec(String(value || "").trim());
  if (!match) return null;
  return {
    index: Number.parseInt(match[1], 10),
    kind: match[2],
    value: match[0],
  };
}

function tokenizeHtml(html) {
  return String(html || "").match(/<[^>]*>|[^<]+/g) || [];
}

function activeStyles(stack) {
  const style = {};
  for (const entry of stack) {
    if (entry.tag === "strong" || entry.tag === "b") style.bold = true;
    if (entry.tag === "em" || entry.tag === "i") style.italics = true;
    if (entry.tag === "u") style.underline = {};
    if (entry.tag === "s" || entry.tag === "del") style.strike = true;
    if (entry.tag === "sub") style.subScript = true;
    if (entry.tag === "sup") style.superScript = true;
    if (entry.footnoteId) style.footnoteId = entry.footnoteId;
    if (entry.citationId) { style.citationId = entry.citationId; style.citationPages = entry.citationPages || ""; }
    if (entry.tag === "code") style.font = "Consolas";
    if (entry.tag === "a" && entry.href) style.link = entry.href;
  }
  return style;
}

function paragraph(tag, parentList) {
  const heading = tag.startsWith("h");
  const types = { li: "listItem", blockquote: "quote", pre: "code" };
  return {
    type: heading ? "heading" : (types[tag] || "paragraph"),
    level: heading ? Number(tag[1]) : 0,
    list: tag === "li" ? parentList : null,
    runs: [],
  };
}

function stackEntry(tag, attrs, list, startedBlock) {
  return {
    tag,
    list,
    href: tag === "a" ? safeHref(attributeValue(attrs, "href")) : "",
    footnoteId: tag === "sup" ? (attributeValue(attrs, "data-footnote-id") || attributeValue(attrs, "data-footnote-ref")) : "",
    citationId: tag === "span" ? attributeValue(attrs, "data-citation-source-id") : "",
    citationPages: tag === "span" ? attributeValue(attrs, "data-citation-pages") : "",
    startedBlock,
  };
}

function imageRun(attrs, assetMap, stack) {
  const source = decodeHtmlEntities(attributeValue(attrs, "src"));
  return {
    image: assetMap.get(source),
    alt: attributeValue(attrs, "alt"),
    professionalMarker: parseDocxProfessionalRenderMarker(
      decodeHtmlEntitiesOnce(attributeValue(attrs, "title")),
    )?.value || "",
    width: Number.parseInt(attributeValue(attrs, "width"), 10) || 0,
    height: Number.parseInt(attributeValue(attrs, "height"), 10) || 0,
    style: activeStyles(stack),
  };
}

// Input has already passed the interchange sanitizer. This pure parser
// describes document structure without loading assets or constructing Word XML.
function structuredBlocks(html, assetMap = new Map()) {
  const blocks = [];
  const stack = [];
  const tableContexts = [];
  let listInstance = 0;
  let current = null;
  let table = null;
  let row = null;
  let cell = null;
  const pushText = (text) => {
    if (!text) return;
    if (!current && !String(text).trim()) return;
    if (!current) current = { type: "paragraph", runs: [] };
    current.runs.push({ text: decodeHtmlEntitiesOnce(text), style: activeStyles(stack) });
  };
  const appendBlock = (block) => (cell?.blocks || blocks).push(block);
  const finishCurrent = () => {
    if (current) { appendBlock(current); current = null; }
  };

  const closeTag = (tag) => {
    const entryIndex = stack.findLastIndex((entry) => entry.tag === tag);
    const entry = stack[entryIndex];
    if (tag === "td" || tag === "th") {
      finishCurrent();
      if (cell && row) row.cells.push(cell);
      cell = null;
    }
    else if (tag === "tr") { if (row && table) table.rows.push(row); row = null; }
    else if (tag === "table") {
      finishCurrent();
      const completedTable = table;
      ({ table, row, cell } = tableContexts.pop() || { table: null, row: null, cell: null });
      if (completedTable) appendBlock(completedTable);
    }
    else if (entry?.startedBlock) finishCurrent();
    if (entryIndex >= 0) stack.splice(entryIndex);
  };

  const openTag = (tag, attrs) => {
    const isList = tag === "ol" || tag === "ul";
    const parentList = isList || tag === "li"
      ? stack.findLast((entry) => entry.list)?.list
      : null;
    const list = isList ? {
      ordered: tag === "ol",
      start: tag === "ol" ? orderedListStart(attributeValue(attrs, "start")) : 1,
      level: (parentList?.level ?? -1) + 1,
      instance: ++listInstance,
    } : null;
    if (isList) finishCurrent();
    if (tag === "br") return pushText("\n");
    if (tag === "hr" || (tag === "div" && attributeValue(attrs, "data-type") === "paper-page-break")) {
      finishCurrent();
      appendBlock(attributeValue(attrs, "data-type") === "paper-page-break"
        ? { type: "pageBreak" }
        : { type: "paragraph", runs: [{ text: "────────", style: {} }] });
      return;
    }
    if (tag === "img") {
      if (!current) current = { type: "paragraph", runs: [] };
      current.runs.push(imageRun(attrs, assetMap, stack));
      return;
    }
    if (tag === "table") {
      finishCurrent();
      tableContexts.push({ table, row, cell });
      table = { type: "table", rows: [] };
      row = null;
      cell = null;
    }
    if (tag === "tr") row = { cells: [] };
    if (tag === "td" || tag === "th") cell = { header: tag === "th", blocks: [] };
    const blockTag = /^(?:p|h[1-6]|li|blockquote|pre|figcaption)$/.test(tag);
    if (blockTag) {
      // Tiptap wraps list and quote content in paragraphs. Keep the first
      // paragraph attached to its container's marker and paragraph style.
      const continuesContainer = tag === "p"
        && current?.runs.length === 0
        && ["listItem", "quote"].includes(current.type);
      if (!continuesContainer) {
        finishCurrent();
        current = paragraph(tag, parentList);
      }
    }
    if (!VOID_TAGS.has(tag)) stack.push(stackEntry(tag, attrs, list, blockTag));
  };

  for (const token of tokenizeHtml(html)) {
    if (!token.startsWith("<")) { pushText(token); continue; }
    const close = /^<\s*\/\s*([a-z0-9-]+)/i.exec(token);
    if (close) {
      closeTag(close[1].toLowerCase());
      continue;
    }
    const open = /^<\s*([a-z0-9-]+)([\s\S]*?)\/?\s*>$/i.exec(token);
    if (open) openTag(open[1].toLowerCase(), open[2]);
  }
  finishCurrent();
  return blocks.filter((block) => (
    block.type === "table" || block.type === "pageBreak" || block.list
    || block.runs?.some((run) => run.image || run.text)
  ));
}

module.exports = {
  parseDocxProfessionalRenderMarker, structuredBlocks,
};
