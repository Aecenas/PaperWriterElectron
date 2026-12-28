// Run from the repo root after a production build. No installed profiles or user files.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const { createSamples } = require("./samples.cjs");
const root = path.resolve("apps/writer/frontend");
const frontend = createRequire(path.join(root, "package.json"));
const { chromium } = frontend("playwright");
const JSZip = require(path.resolve("apps/writer/electron/node_modules/jszip"));
const editorSelector = ".canvas.active-pane .ProseMirror";
const tabSelector = '[data-group-id="primary"] .group-tab:not(.add)';
const round = (v) => Math.round(v * 100) / 100;
const pathFor = (i) => "C:\\letters\\example-" + i + ".letterpaper";
const idFor = (i) => "10000000-0000-4000-8000-" + String(i + 8000).padStart(12, "0");

async function memory(session) {
  await session.send("HeapProfiler.collectGarbage");
  const { usedSize } = await session.send("Runtime.getHeapUsage");
  const { documents, nodes, jsEventListeners } = await session.send("Memory.getDOMCounters");
  return { heapMiB: round(usedSize / 1048576), documents, nodes, jsEventListeners };
}

// Instrument only this disposable renderer. Probe individual transaction fields
// separately from the end-to-end desktop timings in desktop.cjs.
async function profile(editor, page) {
  await editor.evaluate(el => el.editor.commands.focus("end"));
  await page.waitForTimeout(400);
  await editor.evaluate((el) => {
    const instance = el.editor;
    const totals = {};
    const restore = [];
    window.probe = { totals, delays: [], restores: restore };
    const time = (object, key, label) => {
      const original = object[key];
      const own = Object.hasOwn(object, key);
      object[key] = function (...args) {
        const start = performance.now();
        try { return original.apply(this, args); }
        finally {
          const item = totals[label] ??= { calls: 0, ms: 0 };
          item.calls += 1;
          item.ms += performance.now() - start;
        }
      };
      restore.push(() => { if (own) object[key] = original; else delete object[key]; });
    };
    for (const field of instance.state.config.fields) time(field, "apply", field.name);
    time(instance, "emit", "emit");
    time(instance, "getHTML", "getHTML");
    time(instance, "getJSON", "getJSON");
    time(instance.view, "updateState", "view.updateState");
    time(instance.view, "dispatch", "dispatch");
    const record = () => {
      const start = performance.now();
      requestAnimationFrame(() => window.probe.delays.push(performance.now() - start));
    };
    el.addEventListener("beforeinput", record);
    restore.push(() => el.removeEventListener("beforeinput", record));
  });
  for (let i = 0; i < 14; i++) {
    await page.keyboard.insertText("山");
    await page.waitForTimeout(80);
  }
  await page.waitForTimeout(500);
  const result = await editor.evaluate((el) => {
    const { delays, totals, restores } = window.probe;
    restores.forEach(fn => fn());
    delete window.probe;
    return {
      textVerified: el.editor.state.doc.textContent.endsWith("山".repeat(14)),
      frameMs: delays.slice(2),
      totals: Object.fromEntries(Object.entries(totals).filter(([, v]) => v.ms || v.calls)),
    };
  });
  if (result.frameMs.length !== 12) console.error(await editor.evaluate(el => ({
    active: document.activeElement?.className, focused: el.editor.isFocused,
    end: el.editor.state.doc.textContent.slice(-30), popup: document.querySelector("[role=dialog] h2")?.textContent,
  })));
  assert.equal(result.frameMs.length, 12);
  assert.ok(result.textVerified);
  result.frameMs = result.frameMs.map(round);
  Object.values(result.totals).forEach((item) => { item.ms = round(item.ms); });
  return result;
}

async function switchTab(page, index) {
  return page.evaluate(async ({ editorSelector, tabSelector, index }) => {
    const start = performance.now();
    const target = [...document.querySelectorAll(tabSelector)].find((tab) =>
      tab.querySelector(".group-tab-title")?.textContent.trim() === "entry-" + index);
    if (!target) throw new Error("missing tab " + index);
    target.click();
    for (let i = 0; i < 120; i++) {
      await new Promise(requestAnimationFrame);
      const el = document.querySelector(editorSelector);
      if (target.classList.contains("active") && el?.textContent.startsWith("entry-" + index + ":")) {
        return performance.now() - start;
      }
    }
    throw new Error("wrong document on switch to " + index);
  }, { editorSelector, tabSelector, index });
}

async function tabs(page, session, count, cycles) {
  const timings = [];
  for (let i = 1; i <= count; i++) timings.push(round(await switchTab(page, i % count)));
  const memorySamples = [];
  const sample = async (cycle) => {
    await page.waitForTimeout(600);
    memorySamples.push({ cycle, ...await memory(session) });
  };
  await sample(0);
  if (cycles) {
    await page.evaluate((file) => {
      window.paperWriter.openDocument = () => window.paperWriter.openDocumentPath(file);
    }, pathFor(0));
    for (let i = 1; i <= cycles; i++) {
      await page.keyboard.press("Control+w");
      await page.waitForFunction(([s, n]) => document.querySelectorAll(s).length === n, [tabSelector, count - 1]);
      await page.keyboard.press("Control+o");
      await page.waitForFunction(([s, n, editor]) => document.querySelectorAll(s).length === n
        && document.querySelector(editor)?.textContent.startsWith("entry-0:"), [tabSelector, count, editorSelector]);
      await page.locator(editorSelector).focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText("山");
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => document.querySelector(".statusbar-save.saved") !== null
        && window.__paperWriterE2E.calls.saveDocument.length > 0);
      const ok = await page.evaluate((file) => {
        const saves = window.__paperWriterE2E.calls.saveDocument;
        const last = saves.at(-1);
        saves.length = 0;
        return last.currentPath === file && last.document.html.includes("entry-0:")
          && last.document.html.endsWith("山</p>");
      }, pathFor(0));
      assert.ok(ok, "save must target the reopened document");
      await switchTab(page, 1 + i % (count - 1));
      await switchTab(page, 0);
      if (i % 10 === 0 || i === cycles) await sample(i);
    }
  }
  return { switchMs: timings, memorySamples };
}

async function main() {
  const { installDesktopBridgeFixture, openPaperWriter } = await import(
    pathToFileURL(path.join(root, "tests/e2e/support/paperwriter-fixtures.js"))
  );
  const { preview } = await import(pathToFileURL(frontend.resolve("vite")));
  const parent = path.resolve("output/baseline");
  await fs.mkdir(parent, { recursive: true });
  const out = await fs.mkdtemp(path.join(parent, "renderer-"));
  console.log(out);
  const samples = path.join(out, "samples");
  const manifest = await createSamples(samples);
  const read = async (key) => {
    const zip = await JSZip.loadAsync(await fs.readFile(path.join(samples, manifest[key].file)));
    return JSON.parse(await zip.file("document.json").async("string"));
  };
  const server = await preview({ root, preview: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  let browser;
  try {
    const baseURL = server.resolvedUrls.local[0];
    browser = await chromium.launch();
    const cycles = Number(process.env.PW_CYCLES ?? 30);
    assert.ok(Number.isInteger(cycles) && cycles >= 0 && cycles <= 1000);
    const results = { started: new Date(), chromium: browser.version(), cycles, runs: [] };
    const selected = process.argv.slice(2);
    for (const key of selected.length ? selected
      : ["dense", "book", "images50", "images100", "mixed", "tabs10", "tabs30", "tabs50"]) {
      const count = key.startsWith("tabs") ? Number(key.slice(4)) : 1;
      const source = await read(count > 1 ? "short" : key);
      if (key === "mixed") {
        source.footnotes = [{ id: idFor(90), text: "测试脚注" }];
        source.html += '<p>引文<sup data-footnote-ref="true" data-footnote-id="' + idFor(90) + '">1</sup></p><p>混排结尾</p>';
      }
      const documents = Object.fromEntries(Array.from({ length: count }, (_, i) => [
        pathFor(i), count > 1 ? { ...source, documentId: idFor(i), title: "entry-" + i,
          html: "<p>entry-" + i + ":</p>" + source.html } : source,
      ]));
      const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(20000);
        const session = await context.newCDPSession(page);
        await installDesktopBridgeFixture(page, { documents, activePath: pathFor(0) });
        const start = performance.now();
        const errors = await openPaperWriter(page);
        await page.waitForFunction(([editor, tabs, count, title]) =>
          document.querySelector(editor)?.isContentEditable
          && document.querySelectorAll(tabs).length === count
          && document.querySelector(".canvas.active-pane .paper-title-input")?.value === title
          && document.querySelector(editor).textContent.length > 0,
        [editorSelector, tabSelector, count, documents[pathFor(0)].title]);
        const restoredMs = round(performance.now() - start);
        await page.waitForTimeout(650);
        const editor = page.locator(editorSelector);
        const run = { key, restoredMs, memory: await memory(session) };
        if (count > 1) Object.assign(run, await tabs(page, session, count, count === 10 ? cycles : 0));
        else {
          if (key.startsWith("images")) {
            const n = Number(key.slice(6));
            await page.waitForFunction(([s, n]) => [...document.querySelectorAll(s + " img")]
              .filter((image) => image.complete && image.naturalWidth > 0).length === n, [editorSelector, n]);
          }
          if (key === "mixed") {
            run.nodeTypes = await editor.evaluate((el) => {
              const types = new Set();
              el.editor.state.doc.descendants((node) => { types.add(node.type.name); });
              return [...types];
            });
            for (const type of ["table", "image", "blockMath", "paperTableOfContents", "paperFootnoteReference", "paperMermaid"]) {
              assert.ok(run.nodeTypes.includes(type), type + " missing in " + run.nodeTypes.join(", "));
            }
          }
          Object.assign(run, await profile(editor, page));
        }
        assert.deepEqual(errors, []);
        results.runs.push(run);
        await fs.writeFile(path.join(out, "renderer.json"), JSON.stringify(results, null, 2) + "\n");
        console.log(key, restoredMs, run.memory.heapMiB, (run.switchMs || run.frameMs).length);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
