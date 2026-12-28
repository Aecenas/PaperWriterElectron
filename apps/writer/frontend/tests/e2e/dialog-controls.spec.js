import { expect, test } from "@playwright/test";
import {
  createTestAiConfig, createTestDocument, installBrowserPreviewState, installDesktopBridgeFixture, openPaperWriter,
} from "./support/paperwriter-fixtures.js";

async function openModelEditor(page) {
  await installBrowserPreviewState(page, { aiConfig: createTestAiConfig() });
  const errors = await openPaperWriter(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("menuitem", { name: /AI 配置/ }).click();
  const settings = page.locator(".ai-settings-dialog");
  const dialog = page.getByRole("dialog", { name: "编辑模型" });
  const readSaved = () => page.evaluate(() => (
    JSON.parse(localStorage.getItem("paperwriter.aiConfig")).providers.gemini.models
      .find((model) => model.id === "gemini-e2e")
  ));
  async function saveChange(name, field, value) {
    await settings.getByRole("button", { name: "编辑模型：" + name }).click();
    await dialog.getByRole("textbox", { name: field, exact: true }).fill(value);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
    return readSaved();
  }
  return saveChange;
}

test("renaming an existing model keeps implicit defaults and test status until the model changes", async ({ page }) => {
  const saveChange = await openModelEditor(page);
  const renamed = await saveChange("离线测试模型", "模型名称", "新名称");
  expect(renamed).toMatchObject({ name: "新名称", model: "offline-e2e-model", testedOk: true });
  expect(renamed.requestParams).toEqual({});
  const changed = await saveChange("新名称", "模型", "offline-variant");
  expect(changed).toMatchObject({ name: "新名称", model: "offline-variant", testedOk: false });
});

test("changing an existing model parameter resets the connection test", async ({ page }) => {
  const saveChange = await openModelEditor(page);
  const saved = await saveChange("离线测试模型", "service_tier值", "flex");
  expect(saved).toMatchObject({
    requestParams: { service_tier: "flex" }, testedOk: false, testedAt: "",
  });
});

test("Tab and Shift+Tab wrap inside the template picker before focus returns to the tab", async ({ page }) => {
  const file = "C:/letters/tab-focus.letterpaper";
  await installDesktopBridgeFixture(page, {
    documents: { [file]: createTestDocument({ title: "焦点测试" }) }, activePath: file,
  });
  const errors = await openPaperWriter(page);
  const tab = page.getByRole("tab", { name: /焦点测试/ });
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "修改模板" }).click();
  const picker = page.getByRole("dialog", { name: "选择模板" });
  const close = picker.getByRole("button", { name: "关闭模板选择" });
  await close.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(picker.locator("button:enabled").last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(tab).toBeFocused();
  expect(errors).toEqual([]);
});
