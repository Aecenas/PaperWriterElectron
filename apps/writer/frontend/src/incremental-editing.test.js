import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { downloadBrowserBlob } from "./browser-bridge/document-export.js";
import { createBrowserAiApi } from "./browser-bridge/ai-runtime.js";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import {
  changedTextParagraph, computePaperDerivedState, imageNumberAtPosition, updatePaperDerivedState,
} from "./editor-derived-state.js";
import {
  buildEnglishHyphenationDecorationSet, updateEnglishHyphenation,
} from "./editor/english-hyphenation.js";
import {
  changedRangesFromTransaction, collectCheckableTextBlocks, rangesForAffectedBlocks, scanWritingIssues,
} from "./writing-assistance/model.js";
import { WritingAssistanceSession } from "./writing-assistance/controller.js";
import {
  buildPageMap, markOversizeBlocks, waitForPageLayoutResources,
} from "./pagination/page-layout-service.js";
import { createPaneReaders, mergeLivePaneSnapshots } from "./document-workspace/editor-runtime.js";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    blockquote: { group: "block", content: "block+" },
    codeBlock: { group: "block", content: "text*" },
    heading: { group: "block", content: "inline*" },
    paperTableOfContents: { group: "block", content: "block*" },
    image: { group: "block" },
    hardBreak: { group: "inline", inline: true },
    text: { group: "inline" },
  },
  marks: { bold: {}, link: {} },
});
const text = (s, mark) => schema.text(s, mark ? [schema.mark(mark)] : []);
const p = (...content) => schema.node("paragraph", null, content);
const stateOf = (...blocks) => EditorState.create({ doc: schema.node("doc", null, blocks) });
const config = { enabled: true, terminologyRules: [
  { id: "account", incorrect: "帐户", preferred: "账户", enabled: true },
] };

test("incremental stats, structure and hyphenation match a full scan through edits and undo", () => {
  let state = stateOf(
    p(text("inter"), text("national", "bold"), text("书写2026")),
    schema.node("image"), schema.node("heading", null, text("标题")),
    schema.node("paperTableOfContents", null, p(text("不计入"))), schema.node("image"),
    p(text("documentation"), text("example", "link")),
  );
  let derived = computePaperDerivedState(state.doc);
  let decorations = buildEnglishHyphenationDecorationSet(state.doc);
  const apply = (tr) => {
    derived = updatePaperDerivedState(tr, derived);
    decorations = updateEnglishHyphenation(tr, decorations);
    state = state.apply(tr);
    assert.deepEqual(derived, computePaperDerivedState(state.doc));
    const offsets = (set) => set.find().map(({ from, to }) => [from, to]);
    assert.deepEqual(offsets(decorations), offsets(buildEnglishHyphenationDecorationSet(state.doc)));
  };
  assert.equal(updatePaperDerivedState(state.tr, derived), derived);
  const typing = state.tr.insertText("写 author's English-language ", 1);
  assert.ok(changedTextParagraph(typing));
  apply(typing);
  const second = derived.imageItems[1].position;
  assert.equal(imageNumberAtPosition(derived.imageItems, second), 2);
  assert.equal(imageNumberAtPosition(derived.imageItems, second - 1), 1);
  apply(state.tr.step(typing.steps[0].invert(typing.before)));
  apply(state.tr.delete(1, state.doc.firstChild.nodeSize - 1));
  apply(state.tr.insertText("  ", 1));
  apply(state.tr.insertText("internationalization", 1));
  apply(state.tr.insert(4, schema.node("hardBreak")));
  apply(state.tr.addMark(1, 3, schema.mark("link")));
  apply(state.tr.split(3));
  apply(state.tr.join(state.doc.firstChild.nodeSize));
  apply(state.tr.insertText("新", 1).insertText("增", 2));
  apply(state.tr.insertText("第", derived.headingItems[0].pos + 1));
});

test("restricted writing scans handle empty and nested paragraphs, links and overlapping ranges", () => {
  const { doc } = stateOf(p(), schema.node("codeBlock", null, text("帐户")),
    schema.node("blockquote", null, p(text("帐", "bold"), text("户"))),
    p(text("帐户", "link")), p(text("帐户")));
  const all = collectCheckableTextBlocks(doc);
  assert.equal(all.length, 4);
  const restricted = Object.create(doc);
  restricted.descendants = () => assert.fail("unexpected full traversal");
  const ranges = [{ from: 1, to: 1 }, { from: all[1].to, to: all[1].to },
    { from: all[1].from, to: all[1].from }, { from: all[2].from, to: all[2].to }];
  assert.deepEqual(collectCheckableTextBlocks(restricted, ranges), all.slice(0, 3));
  assert.deepEqual(scanWritingIssues({ doc: restricted, ranges, config }),
    scanWritingIssues({ doc, config }).slice(0, 1));
  const tr = EditorState.create({ doc }).tr.insertText("新", doc.content.size - 1)
    .insertText("向前插入一段文字", 1);
  const affected = rangesForAffectedBlocks(tr.doc, changedRangesFromTransaction(tr));
  assert.equal(affected.at(-1).to, tr.doc.content.size - 1);
});

test("a mark-only step mixed with typing also updates writing eligibility", () => {
  const editor = { state: stateOf(p(text("帐户")), p(text("不动")), p()),
    commands: { setWritingAssistanceIssues: () => true } };
  const session = new WritingAssistanceSession({ config, debounceMs: 0 }).attach(editor);
  assert.equal(session.getIssues().length, 1);
  const transaction = editor.state.tr.insertText("帐户", editor.state.doc.content.size - 1)
    .addMark(1, 3, schema.mark("link"));
  editor.state = editor.state.apply(transaction);
  session.handleTransaction({ transaction });
  assert.equal(session.getIssues().length, 1);
  assert.deepEqual(session.getIssues(), scanWritingIssues({ doc: editor.state.doc, config }));
  session.detach();
});

test("rapid edits retain both pending ranges and resets cancel stale work", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const session = new WritingAssistanceSession({ config, onIssuesChange: () => { calls += 1; } });
  const editor = {
    state: stateOf(p(), p(text("中间一段")), p()),
    commands: { setWritingAssistanceIssues: () => true },
  };
  session.attach(editor);
  const edit = (pos) => {
    const transaction = editor.state.tr.insertText("帐户", pos);
    editor.state = editor.state.apply(transaction);
    session.handleTransaction({ transaction });
  };
  edit(editor.state.doc.content.size - 1);
  edit(1);
  t.mock.timers.tick(120);
  assert.equal(session.getIssues().length, 2);
  assert.deepEqual(session.getIssues(), scanWritingIssues({ doc: editor.state.doc, config }));
  edit(1);
  session.setConfig(config);
  t.mock.timers.tick(120);
  assert.equal(calls, 3);
  edit(1);
  editor.state = stateOf(p());
  session.resetDocument();
  t.mock.timers.tick(120);
  assert.deepEqual(session.getIssues(), []);
  edit(1);
  session.detach();
  t.mock.timers.tick(120);
  assert.equal(calls, 4);
});

test("pagination skips paragraph heights, measures positions once and refreshes live lookups", () => {
  const measured = [];
  const children = [false, true, false].map((atomic) => ({
    matches: () => atomic,
    getBoundingClientRect: () => { assert.ok(atomic); return { height: 5000 }; },
  }));
  assert.deepEqual(markOversizeBlocks({ querySelector: () => ({ children }) }), [children[1]]);
  const editor = {
    state: stateOf(p(text("内容")), p(text("第二页"))),
    view: { coordsAtPos: (pos) => {
      measured.push(pos);
      return { left: pos < 4 ? 0 : 1000, top: 0 };
    } },
  };
  const map = buildPageMap({ editor, editorElement: {
    scrollWidth: 1500, getBoundingClientRect: () => ({ left: 0, top: 0 }),
  } });
  assert.ok(map.pageCount >= 2);
  assert.equal(measured.length, new Set(measured).size);
  const count = measured.length;
  map.positionToPage(0);
  assert.equal(measured.length, count + 1);
});

test("page image load, failure and cancellation release listeners and pending decodes", async () => {
  for (const event of ["load", "error", "abort", "decode"]) {
    const controller = new AbortController();
    const image = new EventTarget();
    image.complete = event === "decode";
    image.decode = () => new Promise(() => {});
    const ready = waitForPageLayoutResources({ querySelectorAll: () => [image] }, controller.signal);
    if (image.complete || event === "abort") controller.abort();
    else image.dispatchEvent(new Event(event));
    await ready;
    assert.equal(getEventListeners(image, "error").length + getEventListeners(image, "load").length, 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  }
});

test("canceling one preview chat stops its timer stream and leaves the other intact", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout };
  const api = createBrowserAiApi();
  const events = [];
  const dispose = ["Chunk", "Done", "Error"].map((name) => (
    api["onAi" + name](({ requestId }) => events.push(requestId + name))
  ));
  try {
    await api.generateAi({ requestId: "first" });
    await api.generateAi({ requestId: "second" });
    t.mock.timers.tick(120);
    assert.equal((await api.cancelAi("first")).canceled, true);
    t.mock.timers.tick(500);
    assert.deepEqual(events.filter((event) => event.startsWith("first")), ["firstChunk", "firstError"]);
    assert.deepEqual(events.filter((event) => event.startsWith("second")),
      ["secondChunk", "secondChunk", "secondChunk", "secondDone"]);
    assert.equal((await api.cancelAi("second")).canceled, false);
  } finally {
    dispose.forEach((stop) => stop());
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test("failed download clicks still release both document and AI blob URLs", async (t) => {
  const revoked = [];
  t.mock.method(URL, "createObjectURL", () => "blob:fixture");
  t.mock.method(URL, "revokeObjectURL", (url) => revoked.push(url));
  const previous = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { setTimeout: (fn) => fn() };
  globalThis.document = { createElement: () => ({ click() { throw new Error("click failed"); } }) };
  try {
    assert.throws(() => downloadBrowserBlob("content", "text/plain", "test.txt"), /click failed/);
    await assert.rejects(createBrowserAiApi().exportAiChat(), /click failed/);
    assert.deepEqual(revoked, ["blob:fixture", "blob:fixture"]);
  } finally {
    for (const key of ["window", "document"]) {
      if (previous[key] === undefined) delete globalThis[key];
      else globalThis[key] = previous[key];
    }
  }
});

test("pane serialization is reused only for the same immutable document", () => {
  let calls = 0;
  const ref = { current: { state: stateOf(p()), getHTML() { calls += 1; return this.state.doc.textContent; } } };
  const readers = createPaneReaders(ref);
  assert.equal(readers.readHtml(), "");
  assert.equal(readers.readHtml(), "");
  assert.equal(calls, 1);
  ref.current.state = stateOf(p(text("更新")));
  assert.equal(readers.readHtml(), "更新");
  assert.equal(calls, 2);
  ref.current = null;
  assert.equal(readers.readHtml(), undefined);
});

test("JSON cache pressure preserves live panes and original tab content", () => {
  const tabs = [1, 2, 3].map((id) => ({
    id, document: { html: "<p>原文</p>" }, editorJson: { id }, editorJsonBytes: 30 * 1024 ** 2,
  }));
  const result = mergeLivePaneSnapshots({
    tabs, includeEditorJson: true, liveSnapshots: new Map([[3, tabs[2]]]),
    estimateSerializedBytes: () => assert.fail("unchanged cache serialized twice"),
  });
  assert.equal(result[0].editorJson, tabs[0].editorJson);
  assert.equal(result[1].editorJson, null);
  assert.equal(result[1].document, tabs[1].document);
  assert.equal(result[2].editorJson, tabs[2].editorJson);
});
