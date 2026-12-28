const assert = require("node:assert/strict");
const test = require("node:test");
const { exportSample } = require("./test-support/export-sample.cjs");
const expected = require("./test-support/export-expected.json");

test("complex content matches the reviewed text, Markdown, HTML and Word exports", async () => {
  const actual = await exportSample();
  for (const format of ["txt", "markdown", "html", "docx"]) {
    assert.deepEqual(actual[format], expected[format], format);
  }
  assert.ok(actual.docx.listStart);
  assert.ok(actual.docx.editableEquation);
  assert.equal(actual.docx.pages, 1);
  assert.equal(actual.docx.media.length, 1);
});
