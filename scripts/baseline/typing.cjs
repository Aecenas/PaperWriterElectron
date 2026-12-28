// CPU-only benchmark. Keep document construction outside the timed region.
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const frontend = createRequire(path.resolve("apps/writer/frontend/package.json"));
const { Schema } = frontend("@tiptap/pm/model");
const { EditorState } = frontend("@tiptap/pm/state");
const {
  changedRangesFromTransaction, rangesForAffectedBlocks, scanWritingIssues,
} = frontend("./src/writing-assistance/model.js");
const derived = frontend("./src/editor-derived-state.js");
const schema = new Schema({ nodes: {
  doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {},
} });

function measure(operation) {
  const values = [];
  for (let i = 0; i < 27; i++) {
    const t = performance.now();
    operation(i);
    if (i >= 3) values.push(performance.now() - t);
  }
  values.sort((a, b) => a - b);
  return { median: +values[11].toFixed(4), p95: +values[22].toFixed(4) };
}

const runs = [];
for (const [chars, count] of [[5000, 50], [50000, 500], [100000, 1000], [100000, 4000], [300000, 3000]]) {
  const paragraph = () => schema.node("paragraph", null, schema.text("文".repeat(chars / count)));
  const doc = schema.node("doc", null, Array.from({ length: count }, paragraph));
  const state = EditorState.create({ doc });
  const tr = state.tr.insertText("什莫", doc.content.size - 1);
  const changed = changedRangesFromTransaction(tr);
  const affected = rangesForAffectedBlocks(tr.doc, changed);
  const scan = () => scanWritingIssues({ doc: tr.doc, ranges: affected });
  assert.equal(affected.length, 1);
  assert.equal(scan()[0].actual, "什莫");
  const previous = derived.computePaperDerivedState(doc);
  const update = () => derived.updatePaperDerivedState
    ? derived.updatePaperDerivedState(tr, previous) : derived.computePaperDerivedState(tr.doc);
  assert.deepEqual(update(), derived.computePaperDerivedState(tr.doc));
  runs.push({
    chars, paragraphs: count,
    locate: measure(() => rangesForAffectedBlocks(tr.doc, changed)),
    scan: measure(scan),
    stats: measure(update),
  });
}
console.log(JSON.stringify(runs, null, 2));
