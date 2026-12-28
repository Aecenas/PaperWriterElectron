// All documents are synthetic. Keep the source archives immutable during measurements.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const JSZip = require(path.resolve("apps/writer/electron/node_modules/jszip"));

const date = "2026-07-25T08:00:00.000Z";
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR42mNkYPj/n4GBgQEABQAB/WTN8QAAAABJRU5ErkJggg==";
const id = n => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const repeat = (count, make) => Array.from({ length: count }, (_, i) => make(i)).join("");

function plain(chars, paragraphs) {
  const text = "小城的街道在河边转了个弯旧书店的门前还有几把木椅".repeat(5).slice(0, chars / paragraphs);
  return { title: chars + " 字 · " + paragraphs + " 段", chars, paragraphs,
    html: repeat(paragraphs, () => "<p>" + text + "</p>") };
}

function figures(count) {
  return repeat(count, i => '<figure data-type="paper-image" data-image-id="' + id(1000 + i)
    + '" data-width="30%" data-caption="样图"><img src="' + image + '" alt="样图"></figure><p>样图说明 ' + (i + 1) + '</p>');
}

const article = [
  "<h2>雨后的街道</h2>",
  "<p>下班时雨停了，我绕过车站，沿河走了一段。那家旧书店还开着门，门口搁着一只木箱，上面写着三块钱一本。</p>",
  "<p>我从箱底翻出一本旧地图册。翻到我们住的那一页，河对岸还是一片空地。</p>",
  "<h2>地图上的空白</h2>",
  "<p>老板从柜台底下抽出一摞报纸，把建桥那年的市区图摊在桌上。我们沿着铅笔画的虚线，一直找到了现在的车站。</p>",
  "<blockquote><p>两张地图之间，隔着一座桥。</p></blockquote>",
].join("");

const samples = {
  article: { title: "河边的旧书店", html: article },
  short: plain(5000, 50),
  medium: plain(50000, 500),
  long: plain(100000, 1000),
  dense: plain(100000, 4000),
  book: plain(300000, 3000),
  mixed: { title: "混排与导出", html: [
    '<section data-type="paper-toc"></section><h2>混排与导出</h2>',
    '<ol start="4"><li><p>外层</p><ul><li><p>内层</p></li></ul></li><li><p>下一项</p></li></ol>',
    '<table><tbody><tr><td><p>甲</p><table><tbody><tr><td><p>内表</p></td></tr></tbody></table><p>乙</p></td><td><p>丙</p></td></tr></tbody></table>',
    '<pre><code>first\nsecond</code></pre><div data-type="paper-page-break"></div>',
    '<div data-type="block-math" data-latex="E=mc^2" data-equation-id="' + id(300) + '"></div>',
    '<figure data-type="paper-mermaid" data-diagram-id="' + id(301) + '" data-mermaid-source="flowchart LR&#10;A--&gt;B"></figure>',
    figures(1),
  ].join("") },
  images50: { title: "五十张样图", html: figures(50) },
  images100: { title: "一百张样图", html: figures(100) },
  legacy: { title: "旧格式无身份", version: 1, html: "<p>旧版内容</p>" },
  missingId: { title: "第二版无身份", version: 2, html: "<p>测试文档身份</p>" },
  future: { title: "未来版本只读", version: 999, html: "<p>保留未知字段</p>", extra: { futureField: 42 } },
};

async function createSamples(directory) {
  await fs.mkdir(directory);
  const manifest = {};
  for (const [key, sample] of Object.entries(samples)) {
    const { title, html, version = 3, chars, paragraphs, extra } = sample;
    const document = {
      version, title, html, author: "林舟", letterTemplateId: "fiber-letter", templateId: "fiber",
      fontFamily: "LXGW WenKai Screen", fontSize: 17, createdAt: date, updatedAt: date,
      displayDate: "2026 年 7 月 25 日", ...extra,
    };
    if (version >= 3) document.documentId = id(Object.keys(manifest).length + 1);
    const file = key + (version === 1 ? ".paperdoc" : ".letterpaper");
    const zip = new JSZip();
    zip.file("document.json", JSON.stringify(document), { date: new Date(date) });
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
    const check = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const decoded = JSON.parse(await check.file("document.json").async("string"));
    require("node:assert/strict").deepEqual(decoded, document);
    await fs.writeFile(path.join(directory, file), bytes);
    manifest[key] = { file, version, title, chars, paragraphs, bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex") };
  }
  await fs.writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

module.exports = { createSamples };
