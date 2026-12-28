import { expect, test } from "@playwright/test";
import { createTestDocument, installDesktopBridgeFixture, openPaperWriter } from "../e2e/support/paperwriter-fixtures.js";

const file = "C:/letters/visual.letterpaper";

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-07-25T08:00:00.000Z"));
  await installDesktopBridgeFixture(page, {
    documents: {
      [file]: createTestDocument({
        title: "山间来信", author: "林舟",
        html: "<h2>夏日记事</h2><p>午后风起，沿溪走到石桥。<strong>桥下有鱼。</strong></p><p>明天再去看山。</p>",
      }),
    },
    activePath: file,
  });
  const errors = await openPaperWriter(page);
  await expect(page.locator(".canvas.active-pane .ProseMirror")).toContainText("明天再去看山");
  await page.evaluate(() => document.fonts.ready.then(() => true));
  expect(errors).toEqual([]);
});

test("writing toolbar and the top of the paper", async ({ page }) => {
  // Keep viewport coordinates fixed. A locator screenshot follows a displaced element.
  await expect(page.locator(".top-nav")).toBeVisible();
  await expect(page).toHaveScreenshot("toolbar.png", {
    clip: { x: 0, y: 40, width: 1440, height: 72 },
  });
  const paper = page.locator(".canvas.active-pane .paper-sheet");
  await expect(paper).toBeVisible();
  await expect(page).toHaveScreenshot("paper.png", {
    clip: { x: 402, y: 186, width: 966, height: 440 },
  });
});

test("export dialog in the narrow workspace", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 720 });
  await page.keyboard.press("Control+Alt+e");
  const dialog = page.getByRole("dialog", { name: "导出" });
  await expect(dialog).toBeVisible();
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await expect(page).toHaveScreenshot("export-narrow.png", {
    clip: { x: 105, y: 64, width: 590, height: 632 },
  });
  const start = dialog.getByRole("button", { name: "开始导出" });
  await start.scrollIntoViewIfNeeded();
  await expect(start).toBeInViewport({ ratio: 1 });
  await expect(start).toBeDisabled();
  await expect(dialog.locator("footer")).toHaveScreenshot("export-actions.png");
});
