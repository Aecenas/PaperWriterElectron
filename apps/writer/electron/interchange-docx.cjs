const JSZip = require("jszip");
const { normalizeCitationStyle } = require("./document-model.cjs");
const { segmentDocxTextByEmojiFont } = require("./docx-emoji-font.cjs");
const {
  MAX_CODE_SOURCE_CHARS, warning, decodeImageDataUrl, boundedSemanticText,
} = require("./interchange-limits.cjs");
const {
  escapeHtml, decodeHtmlEntities, decodeHtmlEntitiesOnce, normalizeCodeLanguage,
  attributeValue, htmlToPlainText, docxProfessionalNodePattern,
  decodeProfessionalAttribute, professionalFragmentText,
} = require("./interchange-html.cjs");
const {
  UUID_PATTERN, stableSemanticUuid, normalizedSemanticRawId, semanticCitationHref,
  orderedReferencedItems,
} = require("./interchange-references.cjs");
const {
  parseDocxProfessionalRenderMarker, structuredBlocks,
} = require("./docx-blocks.cjs");

const DOCX_PROFESSIONAL_MAX_NODES = 10_000;
const DOCX_PROFESSIONAL_MAX_SOURCE_CHARS = 8 * 1024 * 1024;
const DOCX_PROFESSIONAL_MAX_SERIALIZED_BYTES = 8 * 1024 * 1024;
const DOCX_SEMANTICS_MAX_ENCODED_CHARS = 16 * 1024 * 1024;
const DOCX_SEMANTICS_MAX_RAW_BYTES = Math.floor(DOCX_SEMANTICS_MAX_ENCODED_CHARS / 4) * 3;

function extractDocxProfessionalContent(html) {
  const entries = [];
  let ordinal = 0;
  for (const match of String(html || "").matchAll(docxProfessionalNodePattern())) {
    if (entries.length >= DOCX_PROFESSIONAL_MAX_NODES) break;
    const attrs = match[2];
    const type = attributeValue(attrs, "data-type");
    ordinal += 1;
    if (type === "paper-code") {
      entries.push({
        kind: "code",
        source: professionalFragmentText(match[3], MAX_CODE_SOURCE_CHARS),
        language: normalizeCodeLanguage(decodeProfessionalAttribute(attributeValue(attrs, "data-code-language"), 48)),
        wrap: /^true$/i.test(attributeValue(attrs, "data-code-wrap")),
      });
    } else if (type === "inline-math") {
      entries.push({
        kind: "inlineMath",
        latex: decodeProfessionalAttribute(attributeValue(attrs, "data-latex"), 20_000),
      });
    } else if (type === "block-math") {
      entries.push({
        kind: "blockMath",
        latex: decodeProfessionalAttribute(attributeValue(attrs, "data-latex"), 20_000),
        rawEquationId: normalizedSemanticRawId(attributeValue(attrs, "data-equation-id")),
        label: boundedSemanticText(decodeProfessionalAttribute(attributeValue(attrs, "data-equation-label"), 512), 512),
        numbering: !/^false$/i.test(attributeValue(attrs, "data-equation-numbering")),
        ordinal,
      });
    } else if (type === "paper-equation-reference") {
      entries.push({
        kind: "equationReference",
        rawEquationId: normalizedSemanticRawId(attributeValue(attrs, "data-equation-id")),
        ordinal,
      });
    } else if (type === "paper-mermaid") {
      entries.push({
        kind: "mermaid",
        source: decodeProfessionalAttribute(attributeValue(attrs, "data-mermaid-source"), 40_000),
        rawDiagramId: normalizedSemanticRawId(attributeValue(attrs, "data-diagram-id")),
        caption: boundedSemanticText(decodeProfessionalAttribute(attributeValue(attrs, "data-caption"), 512), 512),
        ordinal,
      });
    }
  }

  const equationIds = new Map();
  const usedEquationIds = new Set();
  const usedDiagramIds = new Set();
  for (const entry of entries) {
    if (entry.kind !== "blockMath") continue;
    const seed = `${entry.ordinal}:${entry.latex}:${entry.label}`;
    let equationId = UUID_PATTERN.test(entry.rawEquationId)
      ? entry.rawEquationId
      : stableSemanticUuid("equation", seed);
    let attempt = 0;
    while (usedEquationIds.has(equationId)) equationId = stableSemanticUuid("equation", seed, ++attempt);
    usedEquationIds.add(equationId);
    if (entry.rawEquationId && !equationIds.has(entry.rawEquationId)) equationIds.set(entry.rawEquationId, equationId);
    entry.equationId = equationId;
  }
  for (const entry of entries) {
    if (entry.kind === "equationReference") {
      entry.equationId = equationIds.get(entry.rawEquationId)
        || (UUID_PATTERN.test(entry.rawEquationId)
          ? entry.rawEquationId
          : stableSemanticUuid("equation", `missing:${entry.ordinal}:${entry.rawEquationId}`));
    }
    if (entry.kind === "mermaid") {
      const seed = `${entry.ordinal}:${entry.source}:${entry.caption}`;
      let diagramId = UUID_PATTERN.test(entry.rawDiagramId)
        ? entry.rawDiagramId
        : stableSemanticUuid("mermaid", seed);
      let attempt = 0;
      while (usedDiagramIds.has(diagramId)) diagramId = stableSemanticUuid("mermaid", seed, ++attempt);
      usedDiagramIds.add(diagramId);
      entry.diagramId = diagramId;
    }
    delete entry.rawEquationId;
    delete entry.rawDiagramId;
    delete entry.ordinal;
  }
  return entries;
}

function boundedDocxProfessionalContent(entries) {
  const bounded = [];
  let sourceChars = 0;
  let truncated = false;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const contentLength = String(entry?.source || entry?.latex || "").length;
    if (bounded.length >= DOCX_PROFESSIONAL_MAX_NODES || sourceChars + contentLength > DOCX_PROFESSIONAL_MAX_SOURCE_CHARS) {
      truncated = true;
      break;
    }
    bounded.push(entry);
    sourceChars += contentLength;
  }
  return { entries: bounded, truncated };
}

function docxEquationNumberMap(entries) {
  const numbers = new Map();
  let number = 0;
  for (const entry of entries) {
    if (entry.kind !== "blockMath" || entry.numbering === false || numbers.has(entry.equationId)) continue;
    number += 1;
    numbers.set(entry.equationId, number);
  }
  return numbers;
}

function professionalDocxFallbackText(entry, equationNumbers) {
  if (entry.kind === "code") {
    return `⟦代码：${entry.language}；${entry.wrap ? "自动换行" : "不换行"}⟧\n${entry.source}`;
  }
  if (entry.kind === "inlineMath") return `⟦TeX：${entry.latex}⟧`;
  if (entry.kind === "blockMath") {
    const number = equationNumbers.get(entry.equationId);
    return `⟦公式${number ? ` ${number}` : ""}${entry.label ? `：${entry.label}` : ""}⟧\n${entry.latex}`;
  }
  if (entry.kind === "equationReference") {
    const number = equationNumbers.get(entry.equationId);
    return `⟦公式引用${number ? ` ${number}` : "：已缺失"}⟧`;
  }
  if (entry.kind === "mermaid") {
    return `⟦Mermaid${entry.caption ? `：${entry.caption}` : ""}⟧\n${entry.source}`;
  }
  return "";
}

function professionalDocxNodeHtml(entry) {
  if (entry.kind === "code") {
    return `<pre data-type="paper-code" data-code-language="${escapeHtml(entry.language)}" data-code-wrap="${entry.wrap}"><code>${escapeHtml(entry.source)}</code></pre>`;
  }
  if (entry.kind === "inlineMath") {
    return `<span data-type="inline-math" data-latex="${escapeHtml(entry.latex)}"></span>`;
  }
  if (entry.kind === "blockMath") {
    return `<div data-type="block-math" data-latex="${escapeHtml(entry.latex)}" data-equation-id="${entry.equationId}" data-equation-label="${escapeHtml(entry.label)}" data-equation-numbering="${entry.numbering}"></div>`;
  }
  if (entry.kind === "equationReference") {
    return `<span data-type="paper-equation-reference" data-equation-id="${entry.equationId}"></span>`;
  }
  if (entry.kind === "mermaid") {
    return `<figure data-type="paper-mermaid" data-diagram-id="${entry.diagramId}" data-mermaid-source="${escapeHtml(entry.source)}" data-caption="${escapeHtml(entry.caption)}"><pre>${escapeHtml(entry.source)}</pre></figure>`;
  }
  return "";
}

function professionalDocxFallbackHtml(html, _warnings, semanticHtml = html) {
  const entries = extractDocxProfessionalContent(html);
  if (!entries.length) return String(html || "");
  const equationNumbers = docxEquationNumberMap(
    extractDocxProfessionalContent(semanticHtml),
  );
  if (entries.some((entry) => (
    entry.kind === "inlineMath"
    || entry.kind === "blockMath"
    || entry.kind === "mermaid"
  ))) {
    throw new Error("DOCX 公式或 Mermaid 图片替换不完整");
  }
  let entryIndex = 0;
  const source = String(html || "").replace(docxProfessionalNodePattern(), (full) => {
    const entry = entries[entryIndex];
    entryIndex += 1;
    if (!entry) return full;
    const fallback = professionalDocxFallbackText(entry, equationNumbers);
    if (entry.kind === "inlineMath" || entry.kind === "equationReference") {
      return `<span>${escapeHtml(fallback)}</span>`;
    }
    const language = entry.kind === "code" ? entry.language : (entry.kind === "mermaid" ? "mermaid" : "tex");
    return `<pre data-type="paper-code" data-code-language="${escapeHtml(language)}" data-code-wrap="true"><code>${escapeHtml(fallback)}</code></pre>`;
  });
  return source;
}

function professionalKindFromType(value) {
  return ({
    "paper-code": "code",
    "inline-math": "inlineMath",
    "block-math": "blockMath",
    "paper-equation-reference": "equationReference",
    "paper-mermaid": "mermaid",
  })[String(value || "")] || "";
}

function markerFromDocxImageAttributes(attributes) {
  for (const name of ["title", "alt"]) {
    const value = decodeHtmlEntitiesOnce(attributeValue(attributes, name));
    const direct = parseDocxProfessionalRenderMarker(value);
    if (direct) return direct;
    const embedded = /JianjianProfessionalRender:\d{1,6}:(?:inlineMath|blockMath|mermaid)/.exec(value);
    const parsed = parseDocxProfessionalRenderMarker(embedded?.[0]);
    if (parsed) return parsed;
  }
  return null;
}

function boundedDocxImageDimension(attributes, name, limits) {
  const value = decodeHtmlEntitiesOnce(attributeValue(attributes, name)).trim();
  if (!/^[1-9]\d{0,5}$/.test(value)) throw new Error(`图片 ${name} 无效`);
  const amount = Number.parseInt(value, 10);
  if (amount > limits.maxDocxRenderedDimension) throw new Error(`图片 ${name} 超过安全上限`);
  return amount;
}

function collectDocxRenderedImageReplacements(
  renderedHtml,
  semanticHtml,
  limits,
  warnings,
  outputFormat = "docx",
) {
  const replacements = new Map();
  const source = String(renderedHtml || "");
  const outputLabel = outputFormat === "html" ? "HTML" : "DOCX";
  const expected = extractDocxProfessionalContent(semanticHtml);
  const requiredCount = expected.filter((entry) => (
    ["inlineMath", "blockMath", "mermaid"].includes(entry.kind)
  )).length;
  if (!source) {
    if (requiredCount) {
      throw new Error(`${outputLabel} 专业内容图片不完整，缺少 ${requiredCount} 个公式或 Mermaid 预览`);
    }
    return replacements;
  }
  if (Buffer.byteLength(source, "utf8") > limits.maxDocxRenderedHtmlBytes) {
    throw new Error(`${outputLabel} 专业内容临时渲染结果超过安全上限`);
  }
  let markedNodes = 0;
  let totalPngBytes = 0;
  for (const match of source.matchAll(/<img\b([^>]*)>/gi)) {
    const attributes = match[1];
    const marker = markerFromDocxImageAttributes(attributes);
    if (!marker) continue;
    markedNodes += 1;
    if (markedNodes > limits.maxDocxRenderedNodes) {
      throw new Error("DOCX 专业内容图片数量超过安全上限");
    }
    try {
      const expectedEntry = expected[marker.index];
      if (
        !expectedEntry
        || expectedEntry.kind !== marker.kind
        || !["inlineMath", "blockMath", "mermaid"].includes(marker.kind)
      ) {
        throw new Error("图片标记与原始专业节点不一致");
      }
      if (replacements.has(marker.index)) throw new Error("图片标记重复");
      const decoded = decodeImageDataUrl(
        decodeHtmlEntities(attributeValue(attributes, "src")),
        limits.maxDocxRenderedPngBytes,
      );
      if (!decoded || decoded.mime !== "image/png") throw new Error("仅接受真实 PNG");
      const width = boundedDocxImageDimension(attributes, "width", limits);
      const height = boundedDocxImageDimension(attributes, "height", limits);
      if (width * height > limits.maxDocxRenderedPixels) throw new Error("图片像素超过安全上限");
      if (totalPngBytes + decoded.buffer.length > limits.maxDocxRenderedTotalPngBytes) {
        throw new Error("专业内容图片总量超过安全上限");
      }
      const alt = boundedSemanticText(
        decodeHtmlEntitiesOnce(attributeValue(attributes, "alt")),
        920,
      );
      if (
        (marker.kind === "mermaid" && !alt.startsWith("Mermaid："))
        || (marker.kind !== "mermaid" && !alt.startsWith("TeX："))
      ) throw new Error("图片替代文本与专业节点类型不一致");
      totalPngBytes += decoded.buffer.length;
      replacements.set(
        marker.index,
        `<img src="data:image/png;base64,${decoded.buffer.toString("base64")}" alt="${escapeHtml(alt)}" title="${marker.value}" width="${width}" height="${height}">`,
      );
    } catch (error) {
      throw new Error(
        `${outputLabel} 专业内容图片 ${marker.index + 1} 未通过安全校验：${
          boundedSemanticText(error?.message || error, 300)
        }`,
        { cause: error },
      );
    }
  }
  const missing = expected
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry, index }) => (
      ["inlineMath", "blockMath", "mermaid"].includes(entry.kind)
      && !replacements.has(index)
    ));
  if (missing.length) {
    throw new Error(`${outputLabel} 专业内容图片不完整，缺少 ${missing.length} 个公式或 Mermaid 预览`);
  }
  if (replacements.size) {
    warnings.push(warning(
      outputFormat === "html"
        ? "professional-html-rendered-image"
        : "professional-docx-rendered-image",
      outputFormat === "html"
        ? `HTML 已将 ${replacements.size} 个公式或 Mermaid 预览导出为静态 PNG，同时保留受控语义属性中的源码。`
        : `DOCX 已将 ${replacements.size} 个公式或 Mermaid 预览导出为高清 PNG，并在替代文本与笺间元数据中保留源码。`,
    ));
  }
  return replacements;
}

function applyDocxRenderedImageReplacements(html, replacements) {
  if (!replacements?.size) return String(html || "");
  let index = 0;
  return String(html || "").replace(docxProfessionalNodePattern(), (full, _tag, attributes) => {
    const replacement = replacements.get(index);
    const expectedKind = professionalKindFromType(attributeValue(attributes, "data-type"));
    const marker = replacement
      ? markerFromDocxImageAttributes(replacement.replace(/^<img\b|>$/gi, ""))
      : null;
    index += 1;
    return replacement && marker?.kind === expectedKind ? replacement : full;
  });
}

function docxSemanticPayload(html, document, warnings = []) {
  const footnotes = orderedReferencedItems(document?.footnotes, "footnote", html, "data-footnote-id");
  const citationSources = orderedReferencedItems(document?.citationSources, "source", html, "data-citation-source-id");
  const footnoteNumberById = new Map(footnotes.map((item, index) => [item.id, index + 1]));
  const footnoteReferences = [];
  for (const match of String(html || "").matchAll(/<sup\b([^>]*)>[\s\S]*?<\/sup>/gi)) {
    const id = attributeValue(match[1], "data-footnote-id") || attributeValue(match[1], "data-footnote-ref");
    if (!footnoteNumberById.has(id)) continue;
    footnoteReferences.push({ id, number: footnoteNumberById.get(id) });
  }
  const professional = boundedDocxProfessionalContent(extractDocxProfessionalContent(html));
  const professionalContent = [];
  let professionalBytes = 0;
  for (const entry of professional.entries) {
    const serializedBytes = Buffer.byteLength(JSON.stringify(entry), "utf8");
    const addedBytes = serializedBytes + (professionalContent.length ? 1 : 0);
    if (professionalBytes + addedBytes > DOCX_PROFESSIONAL_MAX_SERIALIZED_BYTES) {
      professional.truncated = true;
      break;
    }
    professionalContent.push(entry);
    professionalBytes += addedBytes;
  }
  if (professional.truncated) {
    warnings.push(warning(
      "professional-docx-metadata-truncated",
      "专业内容过多，DOCX 仍保留可读源码，但超出安全预算的节点无法保证再次导入时恢复为结构化节点。",
    ));
  }

  const payload = {
    version: 3,
    footnotes: [],
    citationSources: [],
    footnoteReferences: [],
    citationStyle: normalizeCitationStyle(document?.citationStyle),
    professionalContent,
    professionalContentTruncated: professional.truncated,
    footnotesTruncated: false,
    citationSourcesTruncated: false,
    footnoteReferencesTruncated: false,
  };
  let payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  const appendWithinBudget = (field, entry) => {
    const serializedBytes = Buffer.byteLength(JSON.stringify(entry), "utf8");
    const addedBytes = serializedBytes + (payload[field].length ? 1 : 0);
    if (payloadBytes + addedBytes > DOCX_SEMANTICS_MAX_RAW_BYTES) return false;
    payload[field].push(entry);
    payloadBytes += addedBytes;
    return true;
  };

  let footnoteIndex = 0;
  let citationIndex = 0;
  let footnotesBlocked = false;
  let citationsBlocked = false;
  while (
    (!footnotesBlocked && footnoteIndex < footnotes.length)
    || (!citationsBlocked && citationIndex < citationSources.length)
  ) {
    if (!citationsBlocked && citationIndex < citationSources.length) {
      if (appendWithinBudget("citationSources", citationSources[citationIndex])) citationIndex += 1;
      else citationsBlocked = true;
    }
    if (!footnotesBlocked && footnoteIndex < footnotes.length) {
      if (appendWithinBudget("footnotes", footnotes[footnoteIndex])) footnoteIndex += 1;
      else footnotesBlocked = true;
    }
  }
  payload.citationSourcesTruncated = citationIndex < citationSources.length;
  payload.footnotesTruncated = footnoteIndex < footnotes.length;

  const retainedFootnoteIds = new Set(payload.footnotes.map((item) => item.id));
  const eligibleFootnoteReferences = footnoteReferences.filter((item) => retainedFootnoteIds.has(item.id));
  for (const entry of eligibleFootnoteReferences) {
    if (!appendWithinBudget("footnoteReferences", entry)) break;
  }
  payload.footnoteReferencesTruncated = payload.footnoteReferences.length < footnoteReferences.length;

  if (
    payload.footnotesTruncated
    || payload.citationSourcesTruncated
    || payload.footnoteReferencesTruncated
  ) {
    warnings.push(warning(
      "docx-semantics-metadata-truncated",
      "脚注或文献元数据超过 DOCX 安全预算；正文仍可阅读，但超出预算的项目无法保证再次导入时恢复为结构化内容。",
    ));
  }
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  if (encoded.length > DOCX_SEMANTICS_MAX_ENCODED_CHARS) {
    throw new Error("DOCX 语义元数据超过安全大小上限");
  }
  return encoded;
}

function buildDocxBuffer(html, document, docx, assetMap, semanticHtml = html, warnings = []) {
  if (!docx?.Document || !docx?.Packer || !docx?.Paragraph || !docx?.TextRun) throw new Error("DOCX 导出需要注入 docx");
  const numberingConfig = new Map();
  let listDepthTruncated = false;
  const textRuns = (text, style = {}) => {
    const runs = [];
    String(text).split(/\r\n|\r|\n/).forEach((line, index) => {
      if (index > 0) runs.push(new docx.TextRun({ ...style, break: 1 }));
      for (const chunk of segmentDocxTextByEmojiFont(line)) {
        runs.push(new docx.TextRun({
          text: chunk.text,
          ...style,
          ...(chunk.font ? { font: chunk.font } : {}),
        }));
      }
    });
    return runs;
  };
  const imageTransformation = (run) => {
    const width = Number(run?.width) || 0;
    const height = Number(run?.height) || 0;
    if (!(width > 0 && height > 0)) return { width: 480, height: 320 };
    const fit = Math.min(1, 480 / width, 640 / height);
    return {
      width: Math.max(1, Math.round(width * fit)),
      height: Math.max(1, Math.round(height * fit)),
    };
  };
  const makeRuns = (runs) => (runs || []).flatMap((run) => {
    if (run.image?.buffer && docx.ImageRun) {
      const alt = boundedSemanticText(run.alt || "图片", 920) || "图片";
      const marker = parseDocxProfessionalRenderMarker(run.professionalMarker)?.value || "";
      return [new docx.ImageRun({
        data: run.image.buffer,
        type: run.image.mime.split("/")[1],
        transformation: imageTransformation(run),
        altText: {
          title: marker || alt,
          description: marker ? `${alt} [${marker}]` : alt,
          name: marker || alt,
        },
      })];
    }
    const { link, footnoteId, citationId, citationPages, ...textStyle } = run.style || {};
    const children = textRuns(run.text || run.alt || "", textStyle);
    if (citationId && docx.ExternalHyperlink) {
      return [new docx.ExternalHyperlink({
        link: semanticCitationHref(citationId, citationPages),
        children,
      })];
    }
    return link && docx.ExternalHyperlink
      ? [new docx.ExternalHyperlink({ link, children })]
      : children;
  });
  const paragraphFor = (block) => {
    const options = { children: makeRuns(block.runs) };
    if (block.type === "heading") options.heading = docx.HeadingLevel?.[`HEADING_${block.level}`] || `Heading${block.level}`;
    if (block.type === "quote") options.indent = { left: 720 };
    if (block.type === "code") options.style = "JianjianCode";
    if (block.list) {
      const { ordered, start, instance } = block.list;
      const level = Math.min(8, block.list.level);
      listDepthTruncated ||= level < block.list.level;
      const reference = ordered
        ? (level === 0 && start === 1 ? "jianjian-numbered" : `jianjian-numbered-${level}-${start}`)
        : `jianjian-bullet-${level}`;
      if (!numberingConfig.has(reference)) {
        numberingConfig.set(reference, {
          reference,
          levels: [{
            level,
            start,
            format: ordered ? (docx.LevelFormat?.DECIMAL || "decimal") : (docx.LevelFormat?.BULLET || "bullet"),
            text: ordered ? `%${level + 1}.` : "•",
            alignment: docx.AlignmentType?.START || "start",
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          }],
        });
      }
      options.numbering = { reference, level, instance };
    } else if (block.type === "listItem") {
      options.bullet = { level: 0 };
    }
    if (block.type === "pageBreak") options.children = docx.PageBreak ? [new docx.PageBreak()] : [new docx.TextRun({ text: "", break: 1 })];
    return new docx.Paragraph(options);
  };
  const children = [];
  if (document.title) children.push(new docx.Paragraph({ heading: docx.HeadingLevel?.TITLE || "Title", children: textRuns(document.title) }));
  if (document.author) children.push(new docx.Paragraph({ children: textRuns(document.author, { italics: true }) }));
  const makeBlocks = (blocks) => blocks.flatMap((block) => {
    if (block.type !== "table") return [paragraphFor(block)];
    if (!docx.Table || !docx.TableRow || !docx.TableCell) {
      return block.rows.flatMap((row) => row.cells.flatMap((cell) => makeBlocks(cell.blocks)));
    }
    const rows = block.rows.map((row) => new docx.TableRow({
      children: row.cells.map((cell) => {
        const cellChildren = makeBlocks(cell.blocks);
        // Word requires a paragraph at the end of every table cell.
        if (!cellChildren.length || cell.blocks.at(-1)?.type === "table") {
          cellChildren.push(new docx.Paragraph({ children: [] }));
        }
        return new docx.TableCell({ children: cellChildren });
      }),
    }));
    return [new docx.Table({ rows })];
  });
  children.push(...makeBlocks(structuredBlocks(html, assetMap)));
  if (listDepthTruncated) {
    warnings.push(warning("docx-list-depth", "Word 列表最多支持九级，超出的层级已按第九级导出。"));
  }
  const options = {
    creator: document.author || "笺间",
    title: document.title || "未命名信笺",
    keywords: /\bdata-(?:references|reference-list)\b/i.test(html) ? "jianjian:auto-bibliography" : "",
    customProperties: [{ name: "JianjianSemantics", value: docxSemanticPayload(semanticHtml, document, warnings) }],
    styles: {
      paragraphStyles: [{
        id: "JianjianCode",
        name: "Jianjian Code",
        basedOn: "Normal",
        next: "Normal",
        quickFormat: true,
        run: { font: "Consolas" },
        paragraph: {
          spacing: { before: 80, after: 80 },
          shading: {
            type: docx.ShadingType?.CLEAR || "clear",
            color: "auto",
            fill: "EFF4F2",
          },
        },
      }],
    },
    numbering: { config: [...numberingConfig.values()] },
    sections: [{ properties: {}, children }],
  };
  return Promise.resolve(docx.Packer.toBuffer(new docx.Document(options)));
}

function boundedProfessionalPayloadText(value, maximum) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, maximum);
}

function normalizeEmbeddedDocxProfessionalContent(value) {
  const normalized = [];
  for (const rawEntry of Array.isArray(value) ? value.slice(0, DOCX_PROFESSIONAL_MAX_NODES) : []) {
    if (!rawEntry || typeof rawEntry !== "object") continue;
    const kind = String(rawEntry.kind || "");
    if (kind === "code") {
      normalized.push({
        kind,
        source: boundedProfessionalPayloadText(
          rawEntry.source,
          DOCX_PROFESSIONAL_MAX_SOURCE_CHARS,
        ),
        language: normalizeCodeLanguage(rawEntry.language),
        wrap: rawEntry.wrap === true,
      });
    } else if (kind === "inlineMath") {
      normalized.push({ kind, latex: boundedProfessionalPayloadText(rawEntry.latex, 20_000) });
    } else if (kind === "blockMath") {
      const equationId = normalizedSemanticRawId(rawEntry.equationId);
      if (!UUID_PATTERN.test(equationId)) continue;
      normalized.push({
        kind,
        latex: boundedProfessionalPayloadText(rawEntry.latex, 20_000),
        equationId,
        label: boundedSemanticText(boundedProfessionalPayloadText(rawEntry.label, 512), 512),
        numbering: rawEntry.numbering !== false,
      });
    } else if (kind === "equationReference") {
      const equationId = normalizedSemanticRawId(rawEntry.equationId);
      if (UUID_PATTERN.test(equationId)) normalized.push({ kind, equationId });
    } else if (kind === "mermaid") {
      const diagramId = normalizedSemanticRawId(rawEntry.diagramId);
      if (!UUID_PATTERN.test(diagramId)) continue;
      normalized.push({
        kind,
        source: boundedProfessionalPayloadText(rawEntry.source, 40_000),
        diagramId,
        caption: boundedSemanticText(boundedProfessionalPayloadText(rawEntry.caption, 512), 512),
      });
    }
  }
  return boundedDocxProfessionalContent(normalized);
}

async function readDocxSemanticMetadata(buffer) {
  const empty = {
    bibliographyEnabled: false,
    footnotes: [],
    citationSources: [],
    footnoteReferences: [],
    professionalContent: [],
    professionalContentTruncated: false,
    ommlCount: 0,
  };
  try {
    const archive = await JSZip.loadAsync(buffer);
    let ommlCount = 0;
    for (const entryPath of [
      "word/document.xml",
      "word/footnotes.xml",
      "word/endnotes.xml",
    ]) {
      const entry = archive.file(entryPath);
      if (!entry) continue;
      const xml = await entry.async("string");
      const formulas = xml.match(/<m:oMath\b/gi);
      const paragraphs = formulas?.length ? [] : (xml.match(/<m:oMathPara\b/gi) || []);
      ommlCount = Math.min(10_000, ommlCount + (formulas?.length || paragraphs.length));
    }
    const core = archive.file("docProps/core.xml");
    const coreXml = core ? await core.async("string") : "";
    const bibliographyEnabled = /<cp:keywords\b[^>]*>[\s\S]*?jianjian:auto-bibliography[\s\S]*?<\/cp:keywords>/i.test(coreXml);
    const custom = archive.file("docProps/custom.xml");
    if (!custom) return { ...empty, bibliographyEnabled, ommlCount };
    const customXml = await custom.async("string");
    const encoded = /<property\b(?=[^>]*\bname=["']JianjianSemantics["'])[^>]*>[\s\S]*?<vt:lpwstr\b[^>]*>([\s\S]*?)<\/vt:lpwstr>[\s\S]*?<\/property>/i.exec(customXml)?.[1] || "";
    if (!encoded) return { ...empty, bibliographyEnabled, ommlCount };
    const normalizedEncoded = decodeHtmlEntities(encoded).replace(/\s/g, "");
    if (
      normalizedEncoded.length > DOCX_SEMANTICS_MAX_ENCODED_CHARS
      || normalizedEncoded.length % 4 !== 0
      || !/^[a-z0-9+/]*={0,2}$/i.test(normalizedEncoded)
    ) return { ...empty, bibliographyEnabled, ommlCount };
    const parsed = JSON.parse(Buffer.from(normalizedEncoded, "base64").toString("utf8"));
    if (!parsed || ![1, 2, 3].includes(parsed.version)) {
      return { ...empty, bibliographyEnabled, ommlCount };
    }
    const professional = parsed.version >= 3
      ? normalizeEmbeddedDocxProfessionalContent(parsed.professionalContent)
      : { entries: [], truncated: false };
    return {
      bibliographyEnabled,
      footnotes: Array.isArray(parsed.footnotes) ? parsed.footnotes.slice(0, 10000) : [],
      citationSources: Array.isArray(parsed.citationSources) ? parsed.citationSources.slice(0, 10000) : [],
      footnoteReferences: Array.isArray(parsed.footnoteReferences) ? parsed.footnoteReferences.slice(0, 100000) : [],
      citationStyle: parsed.version >= 2 && parsed.citationStyle && typeof parsed.citationStyle === "object"
        ? normalizeCitationStyle(parsed.citationStyle)
        : undefined,
      professionalContent: professional.entries,
      professionalContentTruncated: Boolean(parsed.professionalContentTruncated || professional.truncated),
      ommlCount,
    };
  } catch {
    return empty;
  }
}

function normalizeDocxFallbackText(value, fromHtml = false) {
  const text = fromHtml
    ? professionalFragmentText(value, 80_000)
    : boundedProfessionalPayloadText(value, 80_000);
  return text
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function restoreDocxProfessionalContent(html, entries, warnings) {
  if (!Array.isArray(entries) || !entries.length) return String(html || "");
  const equationNumbers = docxEquationNumberMap(entries);
  const inlineByFallback = new Map();
  const blockByFallback = new Map();
  const restoredIndexes = new Set();
  let restored = 0;
  let source = String(html || "").replace(/<img\b([^>]*)>/gi, (full, attributes) => {
    const marker = markerFromDocxImageAttributes(attributes);
    if (!marker || restoredIndexes.has(marker.index)) return full;
    const entry = entries[marker.index];
    if (!entry || entry.kind !== marker.kind) return full;
    restoredIndexes.add(marker.index);
    restored += 1;
    return professionalDocxNodeHtml(entry);
  });
  source = source
    .replace(
      /<p\b[^>]*>\s*(<div\b(?=[^>]*\bdata-type=["']block-math["'])[^>]*>[\s\S]*?<\/div>)\s*<\/p>/gi,
      "$1",
    )
    .replace(
      /<p\b[^>]*>\s*(<figure\b(?=[^>]*\bdata-type=["']paper-mermaid["'])[^>]*>[\s\S]*?<\/figure>)\s*<\/p>/gi,
      "$1",
    );
  for (const [entryIndex, entry] of entries.entries()) {
    if (restoredIndexes.has(entryIndex)) continue;
    const expected = normalizeDocxFallbackText(professionalDocxFallbackText(entry, equationNumbers));
    const target = entry.kind === "inlineMath" || entry.kind === "equationReference"
      ? inlineByFallback
      : blockByFallback;
    if (!target.has(expected)) target.set(expected, []);
    target.get(expected).push(entry);
  }
  let preDepth = 0;
  source = (source.match(/<[^>]*>|[^<]+/g) || []).map((token) => {
    if (token.startsWith("<")) {
      if (/^<\s*pre\b/i.test(token)) preDepth += 1;
      if (/^<\s*\/\s*pre\b/i.test(token)) preDepth = Math.max(0, preDepth - 1);
      return token;
    }
    if (preDepth || !inlineByFallback.size) return token;
    const text = decodeHtmlEntitiesOnce(token).replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n");
    let cursor = 0;
    let output = "";
    for (const match of text.matchAll(/⟦(?:TeX：[\s\S]{0,20000}?|公式引用(?: \d{1,10}|：已缺失))⟧/g)) {
      const queue = inlineByFallback.get(match[0]);
      if (!queue?.length) continue;
      output += escapeHtml(text.slice(cursor, match.index));
      output += professionalDocxNodeHtml(queue.shift());
      cursor = match.index + match[0].length;
      restored += 1;
      if (!queue.length) inlineByFallback.delete(match[0]);
    }
    return output ? `${output}${escapeHtml(text.slice(cursor))}` : token;
  }).join("");

  source = source.replace(/<(pre|p)\b[^>]*>([\s\S]*?)<\/\1>/gi, (full, _tag, content) => {
    const visible = normalizeDocxFallbackText(content, true);
    const queue = blockByFallback.get(visible);
    if (!queue?.length) return full;
    const entry = queue.shift();
    if (!queue.length) blockByFallback.delete(visible);
    restored += 1;
    return professionalDocxNodeHtml(entry);
  });

  if (restored) {
    warnings.push(warning(
      "professional-docx-restored",
      `已从笺间 DOCX 元数据恢复 ${restored} 个代码、公式或 Mermaid 节点。`,
    ));
  }
  if (restored < entries.length) {
    warnings.push(warning(
      "professional-docx-restore-partial",
      "部分专业内容的可读源码已在 Word 中发生变化，因此保留为普通文本，未强制恢复为结构化节点。",
      `${restored}/${entries.length}`,
    ));
  }
  return source;
}

function restoreDocxFootnoteReferences(html, references) {
  let index = 0;
  return String(html || "").replace(/<sup\b(?![^>]*\bdata-footnote-(?:id|ref)\b)([^>]*)>([\s\S]*?)<\/sup>/gi, (full, _attrs, content) => {
    const reference = references[index];
    const label = htmlToPlainText(content).replace(/^\[|\]$/g, "").trim();
    if (!reference?.id || !/^\d+$/.test(label)) return full;
    index += 1;
    return `<sup data-footnote-ref="${escapeHtml(reference.id)}">${Math.max(1, Number(reference.number) || 1)}</sup>`;
  });
}

function stripGeneratedDocxFootnoteList(html) {
  return String(html || "").replace(/<h[1-6]\b[^>]*>\s*脚注\s*<\/h[1-6]>\s*<ol\b[^>]*>[\s\S]*?<\/ol>/gi, "");
}

module.exports = {
  professionalDocxFallbackHtml, collectDocxRenderedImageReplacements,
  applyDocxRenderedImageReplacements, buildDocxBuffer, readDocxSemanticMetadata,
  restoreDocxProfessionalContent, restoreDocxFootnoteReferences,
  stripGeneratedDocxFootnoteList,
};
