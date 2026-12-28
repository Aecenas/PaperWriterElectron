import { expect, test } from "@playwright/test";
import { createTestDocument, installDesktopBridgeFixture, openPaperWriter } from "./support/paperwriter-fixtures.js";

test("document search refreshes on edits and stops dispatching after close", async ({ page }) => {
  const path = "C:/e2e/edit-search.letterpaper";
  await installDesktopBridgeFixture(page, {
    documents: { [path]: createTestDocument({ html: "<p>旧词</p>" }) }, activePath: path,
  });
  const errors = await openPaperWriter(page);
  const editor = page.locator(".canvas.active-pane .ProseMirror");
  await expect(editor).toContainText("旧词");
  const search = page.getByLabel("在当前文档中查找", { exact: true });
  await page.keyboard.press("Control+f");
  await search.fill("旧词");
  await expect(page.locator(".paper-search-match")).toHaveCount(1);
  await editor.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("，旧词");
  await expect(page.locator(".paper-search-match")).toHaveCount(2);
  await page.getByRole("button", { name: "展开替换", exact: true }).click();
  await page.getByLabel("替换为", { exact: true }).fill("新词");
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(editor).toContainText("新词，新词");
  await search.fill("新词");
  await expect(page.locator(".paper-search-match")).toHaveCount(2);
  await page.getByRole("button", { name: "关闭查找", exact: true }).click();
  await expect(page.locator(".paper-search-match")).toHaveCount(0);
  await editor.evaluate((el) => {
    window.searchDispatches = 0;
    el.editor.on("transaction", ({ transaction }) => {
      if (Object.keys(transaction.meta).some((key) => key.startsWith("paperDocumentSearch"))) {
        window.searchDispatches += 1;
      }
    });
  });
  await editor.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("，新词");
  await expect(editor).toContainText("新词，新词，新词");
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await page.evaluate(() => window.searchDispatches)).toBe(0);
  await page.keyboard.press("Control+f");
  await search.fill("新词");
  await expect(page.locator(".paper-search-match")).toHaveCount(3);
  expect(errors).toEqual([]);
});
