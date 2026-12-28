import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { readAppStylesSync } from "./style-test-utils.js";

const source = fs.readFileSync(new URL("./GroupTabStrip.jsx", import.meta.url), "utf8");
const contextMenuSource = fs.readFileSync(new URL("./DocumentContextMenu.jsx", import.meta.url), "utf8");
const styles = readAppStylesSync();

test("group tab strip supports scrolling, mixed research tabs and document moves", () => {
  assert.match(source, /group-tab-list/);
  assert.match(source, /data-view-kind/);
  assert.match(source, /onReorder/);
  assert.match(source, /onMoveDocument/);
  assert.match(source, /researchIcon/);
  assert.match(source, /scrollIntoView/);
  assert.match(source, /scrollGroupTabListOnWheel/);
  assert.match(source, /onWheel=/);
  assert.match(styles, /\.group-tab\s*\{[^}]*flex:\s*1 1 156px[^}]*min-width:\s*96px/s);
});

test("document context menu stays keyboard-visible and shares page-view and display-size controls", () => {
  assert.match(contextMenuSource, /MENU_WIDTH\s*=\s*184/);
  assert.match(contextMenuSource, /className={`document-context-view-submenu/);
  assert.match(contextMenuSource, /aria-haspopup="menu"/);
  assert.match(contextMenuSource, /role="menuitemradio"/);
  assert.match(contextMenuSource, /openNestedMenu\("page-view", false\)/);
  assert.match(contextMenuSource, /openNestedMenu\("display-size", false\)/);
  assert.match(contextMenuSource, /aria-label={`显示大小，当前\$\{activeDisplaySizeLabel\}`}/);
  assert.match(contextMenuSource, /aria-label="正文显示大小"/);
  assert.match(contextMenuSource, /PAGE_DISPLAY_SIZE_OPTIONS\.map/);
  assert.match(contextMenuSource, /onKeyDown=\{\(event\) => \{[\s\S]*?event\.key === "ArrowLeft"/);
  assert.match(contextMenuSource, /onDismissRef\.current\?\.\(\)/);
  assert.match(contextMenuSource, /\}, \[menu\]\);/);
  assert.match(contextMenuSource, /版本历史/);
  assert.match(styles, /\.document-context-menu\s*\{[^}]*width:\s*184px/s);
  assert.match(styles, /\.document-context-view-submenu\s*\{[^}]*width:\s*196px/s);
  assert.match(styles, /\.document-context-view-submenu::before\s*\{[^}]*left:\s*-7px[^}]*width:\s*7px/s);
  assert.match(styles, /\.document-context-view-submenu\.opens-left::before\s*\{[^}]*right:\s*-7px[^}]*left:\s*auto/s);
  assert.match(styles, /\.document-context-display-size-submenu > button small\s*\{/);
  assert.match(styles, /\.document-context-menu > button:focus-visible[\s\S]*?box-shadow:/s);
  assert.doesNotMatch(styles, /\.group-tab-template-|--group-tab-template-swatch/);
});
