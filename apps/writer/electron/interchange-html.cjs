const path = require("node:path");
const {
  MAX_CODE_SOURCE_CHARS, boundedSemanticText,
} = require("./interchange-limits.cjs");

const VOID_TAGS = new Set(["br", "hr", "img"]);
const DROP_WITH_CONTENT = ["script", "style", "iframe", "object", "embed", "template", "noscript", "form", "svg", "math"];

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeHtmlEntities(value) {
  return String(value || "")
    .replace(/&#(\d+);?/g, (_match, code) => {
      const number = Number(code);
      return Number.isSafeInteger(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : "";
    })
    .replace(/&#x([0-9a-f]+);?/gi, (_match, code) => {
      const number = Number.parseInt(code, 16);
      return Number.isSafeInteger(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : "";
    })
    .replace(/&nbsp;/gi, "\u00a0")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function decodeHtmlEntitiesOnce(value) {
  return String(value || "")
    .replace(/&#(\d+);?/g, (_match, code) => {
      const number = Number(code);
      return Number.isSafeInteger(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : "";
    })
    .replace(/&#x([0-9a-f]+);?/gi, (_match, code) => {
      const number = Number.parseInt(code, 16);
      return Number.isSafeInteger(number) && number >= 0 && number <= 0x10ffff ? String.fromCodePoint(number) : "";
    })
    .replace(/&nbsp;/gi, "\u00a0")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&");
}

function decodeUriComponentSafe(value) {
  try {
    return decodeURIComponent(String(value || ""));
  } catch {
    return "";
  }
}

function normalizeCodeLanguage(value) {
  const language = boundedSemanticText(value, 48).toLowerCase();
  return /^[a-z0-9_+.-]+$/.test(language) ? language : "plaintext";
}

function parseAttributes(raw) {
  const attributes = [];
  const source = String(raw || "");
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = pattern.exec(source))) {
    attributes.push({ name: match[1].toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? "" });
  }
  return attributes;
}

function attributeValue(raw, name) {
  return parseAttributes(raw).find((entry) => entry.name === name)?.value || "";
}

function safeHref(value) {
  const decoded = decodeHtmlEntities(value).trim();
  if (!decoded || /[\u0000-\u001f\u007f]/.test(decoded)) return "";
  if (/^(?:https?:|mailto:|#)/i.test(decoded)) return decoded;
  if (/^(?:javascript|vbscript|data|file|blob):/i.test(decoded) || /^[\\/]{2}/.test(decoded) || path.win32.isAbsolute(decoded)) return "";
  return decoded;
}

function stripDangerousContainers(html) {
  let output = String(html || "").replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of DROP_WITH_CONTENT) {
    const paired = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    const loose = new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi");
    output = output.replace(paired, "").replace(loose, "");
  }
  return output.replace(/<!doctype[^>]*>/gi, "");
}

function orderedListStart(value) {
  const number = /^[+-]?\d{1,10}$/.test(value) ? Number(value) : 1;
  return number >= -2147483648 && number <= 2147483647 ? number : 1;
}

function docxProfessionalNodePattern() {
  return /<(pre|span|div|figure)\b((?=[^>]*\bdata-type\s*=\s*(?:"(?:paper-code|inline-math|block-math|paper-equation-reference|paper-mermaid)"|'(?:paper-code|inline-math|block-math|paper-equation-reference|paper-mermaid)'))[^>]*)>([\s\S]*?)<\/\1\s*>/gi;
}

function decodeProfessionalAttribute(value, maximum) {
  return decodeHtmlEntitiesOnce(String(value ?? ""))
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, maximum);
}

function professionalFragmentText(value, maximum) {
  return decodeHtmlEntitiesOnce(String(value || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, ""))
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, maximum);
}

function canonicalizeExportPageBreaks(html) {
  const marker = '<div data-type="paper-page-break"></div>';
  return String(html || "")
    .replace(/<div\b(?=[^>]*\bdata-type=["']paper-page-break["'])[^>]*>[\s\S]*?<\/div\s*>/gi, marker)
    .replace(/<div\b(?=[^>]*\bdata-type=["']paper-page-break["'])[^>]*\/\s*>/gi, marker)
    .replace(/<hr\b(?=[^>]*\bdata-type=["']paper-page-break["'])[^>]*\/?>/gi, marker);
}

function htmlToPlainText(html) {
  let source = canonicalizeExportPageBreaks(html);
  const placeholders = [];
  const hold = (value) => `\u0000${placeholders.push(String(value)) - 1}\u0000`;
  const equationNumbers = new Map();
  let nextEquationNumber = 0;
  for (const match of source.matchAll(/<div\b([^>]*\bdata-type=["']block-math["'][^>]*)>/gi)) {
    const id = boundedSemanticText(attributeValue(match[1], "data-equation-id"), 128).toLowerCase();
    if (!id || /^false$/i.test(attributeValue(match[1], "data-equation-numbering")) || equationNumbers.has(id)) continue;
    nextEquationNumber += 1;
    equationNumbers.set(id, nextEquationNumber);
  }
  source = source
    .replace(/<figure\b([^>]*\bdata-type=["']paper-mermaid["'][^>]*)>[\s\S]*?<\/figure>/gi, (_match, attrs) => {
      const caption = boundedSemanticText(decodeHtmlEntitiesOnce(attributeValue(attrs, "data-caption")), 512);
      const mermaid = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-mermaid-source"));
      return hold(`\n[Mermaid${caption ? `：${caption}` : ""}]\n${mermaid}\n`);
    })
    .replace(/<pre\b([^>]*\bdata-type=["']paper-code["'][^>]*)>([\s\S]*?)<\/pre>/gi, (_match, attrs, code) => {
      const language = normalizeCodeLanguage(attributeValue(attrs, "data-code-language"));
      return hold(`\n[代码：${language}]\n${professionalFragmentText(code, MAX_CODE_SOURCE_CHARS)}\n`);
    })
    .replace(/<div\b([^>]*\bdata-type=["']block-math["'][^>]*)>[\s\S]*?<\/div>/gi, (_match, attrs) => {
      const id = boundedSemanticText(attributeValue(attrs, "data-equation-id"), 128).toLowerCase();
      const number = equationNumbers.get(id);
      const label = boundedSemanticText(decodeHtmlEntitiesOnce(attributeValue(attrs, "data-equation-label")), 512);
      const latex = decodeHtmlEntitiesOnce(attributeValue(attrs, "data-latex"));
      return hold(`\n[公式${number ? ` ${number}` : ""}${label ? `：${label}` : ""}]\n${latex}\n`);
    })
    .replace(/<span\b([^>]*\bdata-type=["']inline-math["'][^>]*)>[\s\S]*?<\/span>/gi, (_match, attrs) => (
      hold(`$${decodeHtmlEntitiesOnce(attributeValue(attrs, "data-latex"))}$`)
    ))
    .replace(/<span\b([^>]*\bdata-type=["']paper-equation-reference["'][^>]*)>[\s\S]*?<\/span>/gi, (_match, attrs) => {
      const id = boundedSemanticText(attributeValue(attrs, "data-equation-id"), 128).toLowerCase();
      return hold(`[公式 ${equationNumbers.get(id) || "已缺失"}]`);
    });
  const plainText = decodeHtmlEntities(source
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|h[1-6]|li|blockquote|pre|tr|figure|figcaption|section)>/gi, "\n")
    .replace(/<hr\b[^>]*>/gi, "\n---\n")
    .replace(/<img\b[^>]*\balt\s*=\s*["']([^"']*)["'][^>]*>/gi, "$1")
    .replace(/<[^>]+>/g, ""))
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return plainText
    .replace(/\u0000(\d+)\u0000/g, (_match, index) => placeholders[Number(index)] || "")
    .trim();
}

module.exports = {
  VOID_TAGS, escapeHtml, decodeHtmlEntities, decodeHtmlEntitiesOnce,
  decodeUriComponentSafe, normalizeCodeLanguage, parseAttributes, attributeValue,
  safeHref, stripDangerousContainers, orderedListStart, canonicalizeExportPageBreaks,
  htmlToPlainText, docxProfessionalNodePattern, decodeProfessionalAttribute,
  professionalFragmentText,
};
