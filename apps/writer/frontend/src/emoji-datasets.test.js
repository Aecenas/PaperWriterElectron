import assert from "node:assert/strict";
import test from "node:test";
import { emojiDatasetPlugin } from "../scripts/emoji-datasets.js";
import { createEmojiCatalog } from "./emoji/catalog.js";
import { importEmojiDatasetsForNode } from "./emoji/data.node.js";

test("production emoji data yields identical entries, search terms, order and skin tones", async () => {
  const datasets = (await importEmojiDatasetsForNode()).map((data) => data.default || data);
  const plugin = emojiDatasetPlugin();
  const projected = datasets.map((data, index) => {
    const raw = JSON.stringify(data);
    const path = "node_modules/emojibase-data/" + (index === 0 ? "zh" : "en") + "/compact.json";
    const result = plugin.transform(raw, path);
    assert.ok(result.code.length < raw.length);
    return JSON.parse(result.code);
  });
  assert.equal(plugin.transform("{}", "/other/compact.json"), null);
  assert.deepEqual(createEmojiCatalog(...projected), createEmojiCatalog(...datasets));
});
