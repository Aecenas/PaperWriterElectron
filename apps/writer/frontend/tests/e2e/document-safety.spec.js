import { expect, test } from "@playwright/test";
import {
  createTestDocument, installDesktopBridgeFixture, openPaperWriter,
} from "./support/paperwriter-fixtures.js";

const paths = ["A", "B", "C"].map((name) => `C:\\letters\\${name}.letterpaper`);

async function openTabs(page) {
  const documents = Object.fromEntries(paths.map((path, index) => [path, createTestDocument({
    documentId: "50000000-0000-4000-8000-00000000000" + index,
    title: "Letter " + index,
    html: "<p>Body " + index + "</p>",
  })]));
  await installDesktopBridgeFixture(page, { documents, activePath: paths[0] });
  const errors = await openPaperWriter(page);
  await expect(page.locator(".canvas.active-pane .ProseMirror")).toHaveText("Body 0");
  return errors;
}

async function saveSecondTabBeforePaint(page, scope = page) {
  await scope.getByRole("tab", { name: /Letter 1/ }).evaluate(async (tab) => {
    tab.click();
    await Promise.resolve();
    document.dispatchEvent(new KeyboardEvent("keydown", {
      key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true,
    }));
  });
  await expect.poll(() => page.evaluate(() => window.__paperWriterE2E.calls.saveDocument.length)).toBe(1);
  const saved = await page.evaluate(() => window.__paperWriterE2E.calls.saveDocument[0]);
  expect(saved.currentPath).toBe(paths[1]);
  expect(saved.document.html).toContain("Body 1");
}

test("switching and saving in one frame cannot write the previous tab's body", async ({ page }) => {
  const errors = await openTabs(page);
  await saveSecondTabBeforePaint(page);
  expect(errors).toEqual([]);
});

test("undo stays in the current document and focus selects the save target in each pane", async ({ page }) => {
  const errors = await openTabs(page);
  const active = page.locator(".canvas.active-pane .ProseMirror");
  await active.fill("Edited A");
  await page.getByRole("tab", { name: /Letter 1/ }).click();
  await expect(active).toHaveText("Body 1");
  await active.click();
  await page.keyboard.press("Control+z");
  await expect(active).toHaveText("Body 1");

  await page.getByRole("tab", { name: /Letter 1/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "移到右侧" }).click();
  const right = page.locator(".right-split-canvas .ProseMirror");
  await expect(right).toHaveText("Body 1");
  await right.fill("Edited B");
  await page.keyboard.press("Control+s");
  await expect.poll(() => page.evaluate(() => window.__paperWriterE2E.calls.saveDocument.length)).toBe(1);
  await page.getByRole("tab", { name: /Letter 0/ }).click();
  await expect(active).toHaveText("Edited A");
  await active.click();
  await page.keyboard.press("Control+s");
  await expect.poll(() => page.evaluate(() => window.__paperWriterE2E.calls.saveDocument.length)).toBe(2);
  const saves = await page.evaluate(() => window.__paperWriterE2E.calls.saveDocument);
  expect(saves.map((save) => save.currentPath)).toEqual([paths[1], paths[0]]);
  expect(saves[0].document.html).toContain("Edited B");
  expect(saves[1].document.html).toContain("Edited A");
  expect(errors).toEqual([]);
});

test("switching twice before paint preserves the intermediate tab's cached content", async ({ page }) => {
  const errors = await openTabs(page);
  await page.locator('[data-group-id="primary"] [role="tab"]').evaluateAll(async (tabs) => {
    tabs[1].click();
    await Promise.resolve();
    tabs[2].click();
  });
  const editor = page.locator(".canvas.active-pane .ProseMirror");
  await expect(editor).toHaveText("Body 2");
  await page.getByRole("tab", { name: /Letter 1/ }).click();
  await expect(editor).toHaveText("Body 1");
  expect(errors).toEqual([]);
});

test("immediate saves in the right group use the newly selected document", async ({ page }) => {
  const errors = await openTabs(page);
  const primary = page.locator('[data-group-id="primary"]');
  const secondary = page.locator('[data-group-id="secondary"]');
  for (const index of [1, 2]) {
    await primary.getByRole("tab", { name: new RegExp("Letter " + index) }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "移到右侧" }).click();
    await expect(page.locator(".right-split-canvas .ProseMirror")).toHaveText("Body " + index);
  }
  await saveSecondTabBeforePaint(page, secondary);
  expect(errors).toEqual([]);
});

test("reloading a right-pane conflict replaces its editor and subsequent saves", async ({ page }) => {
  const errors = await openTabs(page);
  await page.getByRole("tab", { name: /Letter 1/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "移到右侧" }).click();
  const editor = page.locator(".right-split-canvas .ProseMirror");
  await expect(editor).toHaveText("Body 1");
  await editor.fill("New draft");
  await expect(page.locator(".group-tab-dot")).toHaveCount(1);
  await page.evaluate(() => {
    const save = window.paperWriter.saveDocument;
    window.paperWriter.saveDocument = async () => {
      window.paperWriter.saveDocument = save;
      return { conflict: true, conflictCopyPath: "draft-copy.letterpaper" };
    };
  });
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "重新载入磁盘版" }).click();
  await expect(editor).toHaveText("Body 1");
  await expect(page.locator(".group-tab-dot")).toHaveCount(0);
  await editor.click();
  await page.keyboard.press("Control+s");
  await expect.poll(() => page.evaluate(() => window.__paperWriterE2E.calls.saveDocument[0]?.document.html))
    .toContain("Body 1");
  expect(errors).toEqual([]);
});

test("closing with one edited background tab keeps the draft on cancel", async ({ page }) => {
  const errors = await openTabs(page);
  const editor = page.locator(".canvas.active-pane .ProseMirror");
  await editor.fill("Unsaved text");
  await expect(page.locator(".group-tab-dot")).toHaveCount(1);
  await page.getByRole("tab", { name: /Letter 1/ }).click();
  await expect(editor).toHaveText("Body 1");
  await page.evaluate(() => window.__paperWriterE2E.emit("app:close-request", {}));
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("1 篇信笺尚未保存");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect.poll(() => page.evaluate(() => window.__paperWriterE2E.calls.closeCanceled.length)).toBe(1);
  await page.getByRole("tab", { name: /Letter 0/ }).click();
  await expect(editor).toHaveText("Unsaved text");
  await page.evaluate(() => window.__paperWriterE2E.emit("app:close-request", {}));
  await expect(dialog).toContainText("当前信笺尚未保存");
  await dialog.getByRole("button", { name: "取消" }).click();
  expect(errors).toEqual([]);
});

test("a failed export requires a fresh destination and canceling a new picker preserves success", async ({ page }) => {
  const errors = await openTabs(page);
  const editor = page.locator(".canvas.active-pane .ProseMirror");
  await editor.fill("未保存的导出内容");
  const before = await editor.evaluate((el) => el.editor.getJSON());
  await page.evaluate(() => {
    const exportFile = window.paperWriter.exportEditable;
    const pick = window.paperWriter.pickExportPath;
    let attempts = 0;
    let picks = 0;
    window.paperWriter.exportEditable = async (...args) => {
      if (++attempts === 1) throw new Error("Write failed");
      return exportFile(...args);
    };
    window.paperWriter.pickExportPath = async (...args) => (
      ++picks === 3 ? { canceled: true } : pick(...args)
    );
  });
  await page.getByRole("button", { name: "出入", exact: true }).click();
  await page.getByRole("menuitem", { name: /导出信笺/ }).click();
  const dialog = page.getByRole("dialog", { name: "导出" });
  await dialog.getByRole("radio", { name: /Markdown/ }).check();
  const pick = dialog.getByRole("button", { name: "选择位置" });
  const start = dialog.getByRole("button", { name: "开始导出" });
  await pick.click();
  await start.click();
  await expect(dialog.getByRole("alert")).toContainText("Write failed");
  expect(await editor.evaluate((el) => el.editor.getJSON())).toEqual(before);
  expect(await page.evaluate(() => window.__paperWriterE2E.calls.saveDocument)).toEqual([]);
  await expect(page.locator(".statusbar-save.dirty")).toHaveCount(1);
  await expect(start).toBeDisabled();
  await pick.click();
  await start.click();
  const close = dialog.getByRole("button", { name: "关闭", exact: true });
  await expect(close).toBeVisible();
  await pick.click();
  await expect(close).toBeVisible();
  await expect(dialog.getByLabel("导出路径")).toHaveValue("Letter 0.md");
  expect(errors).toEqual([]);
});
