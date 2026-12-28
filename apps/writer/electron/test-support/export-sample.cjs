const JSZip = require("jszip");
const docx = require("docx");
const mammoth = require("mammoth");
const { createDocumentInterchange } = require("../document-interchange.cjs");

const note = "11111111-1111-4111-8111-111111111111";
const reference = "22222222-2222-4222-8222-222222222222";
const equation = "33333333-3333-4333-8333-333333333333";
const source = {
  title: "写作样本",
  author: "作者",
  html: [
    "<h2>甲 &amp; 乙</h2>",
    `<p>第一行<br>第二行<strong>加粗</strong><sup data-footnote-ref="true" data-footnote-id="${note}">8</sup>引用<span data-citation-source-id="${reference}" data-citation-pages="8-9">9</span></p>`,
    '<ol start="4"><li><p>外层</p><ul><li><p>内层</p></li></ul></li><li><p>尾项</p></li></ol>',
    "<table><tr><td><p>甲列</p><table><tr><td><p>内表</p></td></tr></table><p>内表后</p></td><td><p>乙列</p></td></tr></table>",
    '<div data-type="paper-page-break"></div>',
    '<pre data-type="paper-code" data-code-language="javascript"><code>if (a &lt; b) {\n  count++;\n}</code></pre>',
    `<div data-type="block-math" data-latex="E=mc^2" data-equation-id="${equation}" data-equation-numbering="true"></div>`,
    '<section data-reference-list="[]"></section>',
  ].join(""),
  footnotes: [{ id: note, text: "脚注说明" }],
  citationSources: [{ id: reference, title: "写作研究", authors: ["甲"], year: "2026", text: "甲. 写作研究. 2026" }],
};
const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR42mNkYPj/n4GBgQEABQAB/WTN8QAAAABJRU5ErkJggg==";
const renderedHtml = `<img src="data:image/png;base64,${png}" title="JianjianProfessionalRender:1:blockMath" alt="TeX：E=mc^2" width="160" height="40">`;

async function exportSample() {
  const interchange = createDocumentInterchange({ docx, mammoth });
  const summary = {};
  for (const format of ["txt", "markdown", "html", "docx"]) {
    const exported = await interchange.exportDocument({
      format, document: structuredClone(source),
      renderedHtml,
    });
    const warnings = exported.warnings.map((item) => item.code);
    if (format !== "docx") {
      const text = exported.buffer.toString("utf8").replaceAll("\r\n", "\n");
      summary[format] = { text: format === "html" ? /<body[^>]*>([\s\S]*?)<\/body>/.exec(text)[1] : text, warnings };
      continue;
    }
    // ZIP timestamps and relationship IDs vary. Check visible structure,
    // page boundaries, list offsets and the material actually embedded.
    const zip = await JSZip.loadAsync(exported.buffer, { checkCRC32: true });
    const xml = await zip.file("word/document.xml").async("string");
    const numbering = await zip.file("word/numbering.xml").async("string");
    const converted = await mammoth.convertToHtml({ buffer: exported.buffer });
    const imported = await interchange.importDocument({
      format, sourcePath: "roundtrip.docx", buffer: exported.buffer,
    });
    summary.docx = {
      html: converted.value, warnings,
      pages: (xml.match(/<w:br w:type="page"\s*\/>/g) || []).length,
      listStart: /<w:start(?:Override)? w:val="4"/.test(numbering),
      media: await Promise.all(zip.file(/^word\/media\/.+\.png$/).map((entry) => entry.async("base64"))),
      note: imported.document.footnotes.map((item) => item.text),
      references: imported.document.citationSources.map((item) => item.title),
      editableEquation: imported.document.html.includes('data-latex="E=mc^2"'),
    };
  }
  return summary;
}

module.exports = { exportSample };
