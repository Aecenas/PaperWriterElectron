import { expect, test } from "@playwright/test";
import {
  createTestAiConfig, createTestDocument, installDesktopBridgeFixture, openPaperWriter,
} from "./support/paperwriter-fixtures.js";

import { publicBrowserAiConfig } from "../../src/browser-ai-config.js";

const first = "C:/letters/first.letterpaper";
const second = "C:/letters/second.letterpaper";
const secondId = "10000000-0000-4000-8000-000000000002";

test.beforeEach(async ({ page }) => {
  await installDesktopBridgeFixture(page, {
    aiConfig: publicBrowserAiConfig(createTestAiConfig()),
    activePath: first,
    documents: {
      [first]: createTestDocument({ title: "甲信笺", body: "原文甲" }),
      [second]: createTestDocument({ title: "乙信笺", documentId: secondId, body: "原文乙" }),
    },
  });
});

test("interchange menu exposes export, import and migration in order without a divider", async ({ page }) => {
  const errors = await openPaperWriter(page);
  const button = page.getByRole("button", { name: "出入", exact: true });
  await expect(button.locator("svg.lucide-download")).toBeVisible();
  await expect(page.getByRole("button", { name: "交换", exact: true })).toHaveCount(0);
  await button.click();
  const menu = page.getByRole("menu");
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(3);
  await expect(items).toHaveText([/导出信笺/, /导入文档/, /备份与迁移/]);
  await expect(menu.locator('[role="separator"],hr,.nav-menu-divider')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("spread view keeps the move action visible but disabled for that tab only", async ({ page }) => {
  const errors = await openPaperWriter(page);
  const a = page.getByRole("tab", { name: /甲信笺/ });
  const b = page.getByRole("tab", { name: /乙信笺/ });
  await a.click({ button: "right" });
  await page.getByRole("menuitem", { name: /页面视图，当前/ }).click();
  await page.getByRole("menuitemradio", { name: "双页", exact: true }).click();
  await expect(page.locator(".canvas.active-pane.page-view-spread")).toBeVisible();
  await a.click({ button: "right" });
  const move = page.getByRole("menuitem", { name: "移到右侧" });
  await expect(move).toBeVisible();
  await expect(move).toBeDisabled();
  await expect(move).toHaveAttribute("title", "当前页面视图不支持开启右侧编辑组");
  await page.keyboard.press("Escape");
  await b.click({ button: "right" });
  await expect(move).toBeEnabled();
  await expect(a).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("template and history dialogs restore focus to the invoking background tab", async ({ page }) => {
  const errors = await openPaperWriter(page);
  const a = page.getByRole("tab", { name: /甲信笺/ });
  const b = page.getByRole("tab", { name: /乙信笺/ });
  await page.evaluate(() => {
    window.paperWriter.listDocumentHistory = async (id) => {
      window.historyTarget = id;
      return { ok: true, entries: [] };
    };
  });
  await b.click({ button: "right" });
  const template = page.getByRole("menuitem", { name: "修改模板" });
  await expect(template.locator("svg.lucide-layout-template")).toHaveAttribute("width", "16");
  await expect(page.getByRole("menuitemradio")).toHaveCount(0);
  await template.click();
  const chooser = page.getByRole("dialog", { name: "选择模板" });
  await expect(chooser).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await chooser.getByRole("button", { name: "关闭模板选择" }).click();
  await expect(b).toBeFocused();
  await expect(a).toHaveAttribute("aria-selected", "true");
  await b.click({ button: "right" });
  await page.getByRole("menuitem", { name: /版本历史/ }).click();
  const history = page.getByRole("dialog", { name: "版本历史" });
  await expect(history).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.historyTarget)).toBe(secondId);
  await history.getByRole("button", { name: "关闭版本历史" }).click();
  await expect(b).toBeFocused();
  await expect(a).toHaveAttribute("aria-selected", "true");
  expect(errors).toEqual([]);
});

test("network interruption during collaboration never applies a partial proposal", async ({ page }) => {
  const errors = await openPaperWriter(page);
  await page.evaluate(() => {
    const { emit } = window.__paperWriterE2E;
    window.paperWriter.routeAiCollaboration = async () => ({ ok: true, mode: "collaborate" });
    window.paperWriter.planAiCollaboration = ({ requestId }) => new Promise((resolve, reject) => {
      window.interruptReply = () => reject(new Error("测试连接中断"));
      emit("ai:collaboration:event", { requestId, type: "receiving-model", message: "正在接收修改方案" });
    });
    window.commitCount = 0;
    window.paperWriter.prepareAiCollaborationCommit = async () => { window.commitCount++; };
  });
  const editor = page.locator(".canvas:not(.ai-chat-canvas) .ProseMirror").first();
  await expect(editor).toHaveText("原文甲");
  const before = await editor.evaluate((el) => el.editor.getJSON());
  await page.locator(".ai-feature-trigger").click();
  await page.getByRole("dialog", { name: "选择 AI 模式" }).getByRole("button", { name: /AI协作/ }).click();
  const prompt = "请添加一个表格";
  const composer = page.locator(".ai-chat-composer textarea");
  await composer.fill(prompt);
  await page.locator(".ai-chat-send-button").click();
  await expect(page.locator(".ai-collaboration-running-message")).toBeVisible();
  await page.waitForFunction(() => typeof window.interruptReply === "function");
  await page.evaluate(() => window.interruptReply());
  await expect(composer).toHaveValue(prompt);
  await expect(page.locator(".ai-collaboration-running-message")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "待审阅修改" })).toHaveCount(0);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  expect(await editor.evaluate((el) => el.editor.getJSON())).toEqual(before);
  expect(await page.evaluate(() => window.commitCount)).toBe(0);
  expect(errors).toEqual([]);
});
