export const EMPTY_PAPER_DERIVED_STATE = Object.freeze({
  stats: Object.freeze({ words: 0, paragraphs: 0, images: 0, quotes: 0, pageBreaks: 0, pages: 1 }),
  outlineItems: Object.freeze([]),
  headingItems: Object.freeze([]),
  imageItems: Object.freeze([]),
  tableOfContentsPositions: Object.freeze([]),
  hasFinalizedBreak: false,
  hasTableOfContents: false,
  imageCount: 0,
});

// Only a closed, inline replacement in one ordinary top-level paragraph
// can reuse the rest of the previous document's structural information.
export function changedTextParagraph(transaction) {
  if (transaction.steps?.length !== 1) return null;
  const step = transaction.steps[0];
  if (step.jsonID !== "replace" || step.slice.openStart || step.slice.openEnd) return null;
  const start = transaction.before.resolve(step.from);
  if (start.depth !== 1 || start.parent.type.name !== "paragraph" || step.to > start.end()) return null;
  const after = transaction.doc.resolve(step.from).parent;
  if (!start.parent.sameMarkup(after)) return null;
  for (const node of [start.parent, after]) {
    for (let index = 0; index < node.childCount; index += 1) {
      if (!node.child(index).isText) return null;
    }
  }
  return { before: start.parent, after, pos: start.before() };
}

export function updatePaperDerivedState(transaction, previous) {
  if (!transaction.docChanged) return previous;
  const change = changedTextParagraph(transaction);
  if (!change || !previous) return computePaperDerivedState(transaction.doc);
  const { before, after, pos } = change;
  const delta = after.nodeSize - before.nodeSize;
  const words = previous.stats.words + computePaperDerivedState(after).stats.words
    - computePaperDerivedState(before).stats.words;
  const paragraphs = previous.stats.paragraphs + Number(Boolean(after.textContent.trim()))
    - Number(Boolean(before.textContent.trim()));
  const next = { ...previous, stats: { ...previous.stats, words, paragraphs } };
  if (!delta) return next;
  // Structural items are sorted. Preserve array identity for unaffected lists.
  if (previous.outlineItems.at(-1)?.pos > pos) {
    next.outlineItems = previous.outlineItems.map((item) => {
      if (item.pos < pos) return item;
      const shifted = item.pos + delta;
      const id = item.type === "toc" ? `toc-${shifted}` : `${shifted}-${item.level}-${item.text}`;
      return { ...item, pos: shifted, id };
    });
  }
  if (previous.headingItems.at(-1)?.pos > pos) {
    next.headingItems = previous.headingItems.map((item) => {
      if (item.pos < pos) return item;
      const shifted = item.pos + delta;
      return { ...item, pos: shifted, id: `heading-${shifted}-${item.level}` };
    });
  }
  if (previous.tableOfContentsPositions.at(-1)?.pos > pos) {
    next.tableOfContentsPositions = previous.tableOfContentsPositions.map((item) => (
      item.pos < pos ? item : { ...item, pos: item.pos + delta }
    ));
  }
  if (previous.imageItems.at(-1)?.position > pos) {
    next.imageItems = previous.imageItems.map((item) => (
      item.position < pos ? item : { ...item, position: item.position + delta }
    ));
  }
  return next;
}

export function imageNumberAtPosition(items, position) {
  let low = 0;
  let high = (items?.length || 0) - 1;
  while (low <= high) {
    const index = (low + high) >>> 1;
    if (items[index].position === position) return items[index].number;
    if (items[index].position < position) low = index + 1;
    else high = index - 1;
  }
  return 1;
}

export function computePaperDerivedState(doc) {
  if (!doc?.descendants) return EMPTY_PAPER_DERIVED_STATE;
  const outlineItems = [];
  const headingItems = [];
  const imageItems = [];
  const tableOfContentsPositions = [];
  let lastTextEnd = null;
  let words = 0;
  let insideLatinWord = false;
  let paragraphs = 0;
  let images = 0;
  let quotes = 0;
  let pageBreaks = 0;
  let hasFinalizedBreak = false;
  let hasTableOfContents = false;

  doc.descendants((node, pos) => {
    const type = node.type?.name || "";
    if (node.isText) {
      if (lastTextEnd !== null && pos > lastTextEnd) insideLatinWord = false;
      const text = node.text || node.textContent || "";
      for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        const code = text.charCodeAt(index);
        if (code >= 0x4e00 && code <= 0x9fff) {
          words += 1;
          insideLatinWord = false;
        } else if (
          (code >= 0x30 && code <= 0x39)
          || (code >= 0x41 && code <= 0x5a)
          || (code >= 0x61 && code <= 0x7a)
        ) {
          if (!insideLatinWord) words += 1;
          insideLatinWord = true;
        } else if (!(insideLatinWord && (character === "-" || character === "'"))) {
          insideLatinWord = false;
        }
      }
      lastTextEnd = pos + node.nodeSize;
      return;
    }
    if (node.isTextblock && node.textContent?.trim()) paragraphs += 1;
    if (type === "image") {
      images += 1;
      imageItems.push({ position: pos, number: images });
    }
    if (type === "blockquote") quotes += 1;
    if (type === "paperPageBreak") pageBreaks += 1;
    if (type === "paperFinalizedBreak") hasFinalizedBreak = true;
    if (type === "paperTableOfContents") {
      hasTableOfContents = true;
      tableOfContentsPositions.push({ pos, nodeSize: node.nodeSize });
      outlineItems.push({ id: `toc-${pos}`, type: "toc", level: 1, text: "目录", pos });
      return false;
    }
    if (type === "heading") {
      const level = Number(node.attrs?.level) || 1;
      const text = node.textContent?.trim();
      if (level >= 1 && level <= 4 && text) {
        headingItems.push({
          id: `heading-${pos}-${level}`,
          level,
          text,
          pos,
          numberingMode: ["inherit", "on", "off"].includes(node.attrs?.numberingMode) ? node.attrs.numberingMode : "inherit",
        });
        outlineItems.push({
          id: `${pos}-${level}-${text}`,
          type: "heading",
          level,
          text,
          pos,
          numberingMode: ["inherit", "on", "off"].includes(node.attrs?.numberingMode) ? node.attrs.numberingMode : "inherit",
        });
      }
    }
    return true;
  });

  return {
    stats: {
      words,
      paragraphs,
      images,
      quotes,
      pageBreaks,
      pages: pageBreaks + 1,
    },
    outlineItems,
    headingItems,
    imageItems,
    tableOfContentsPositions,
    hasFinalizedBreak,
    hasTableOfContents,
    imageCount: images,
  };
}
