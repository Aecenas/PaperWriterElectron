// Run from a freshly built workspace. Uses the same isolated Electron entry as electron-smoke.mjs.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createRequire } = require("node:module");
const { createSamples } = require("./samples.cjs");
const desktopRoot = path.resolve("apps/writer/electron");
const desktop = createRequire(path.join(desktopRoot, "package.json"));
const frontend = createRequire(path.resolve("apps/writer/frontend/package.json"));
const { _electron: electron } = frontend("playwright");
const JSZip = desktop("jszip");
const editor = ".canvas.active-pane .ProseMirror";
const round = n => Math.round(n * 10) / 10;
const writeJson = (file, data) => fs.writeFile(file, JSON.stringify(data, null, 2) + "\n");

async function captureViews(page, out) {
  const button = name => page.getByRole("button", { name, exact: true });
  const shot = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForTimeout(350);
    await page.locator(".status-toast").waitFor({ state: "hidden" });
    await page.screenshot({ path: path.join(out, name + ".png"), scale: "css",
      animations: "disabled", caret: "hide" });
  };
  // Keep the machine's file paths out of the reference images.
  await page.getByRole("tab", { name: "结构", exact: true }).click();
  await page.locator(".folder-path-main").waitFor({ state: "hidden" });
  await shot("01-writing");
  await button("出入").click();
  await page.getByRole("menuitem", { name: /导出信笺/ }).click();
  await button("关闭导出窗口").waitFor();
  await shot("02-export");
  await button("关闭导出窗口").click();
  await button("设置").click();
  await page.getByRole("menuitem", { name: /AI 配置/ }).click();
  await page.getByRole("dialog").waitFor();
  await shot("03-ai-settings");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 800, height: 720 });
  await shot("04-narrow");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date("2026-07-25T08:00:00.000Z"));
  const primary = page.locator('[data-group-id="primary"]');
  await primary.getByRole("button", { name: "在当前组新建信笺" }).click();
  await page.locator(".canvas.active-pane .paper-title-input").fill("地图册旁注");
  await page.locator(editor).fill("两张地图标注的车站位置不同，需要再核对一次。");
  await primary.locator(".group-tab.active").click({ button: "right" });
  await page.getByRole("menuitem", { name: "移到右侧" }).click();
  await page.locator('[data-group-id="secondary"] .group-tab.active').waitFor();
  await shot("05-split");
}

async function exercise(page, file, sample) {
  const surface = page.locator(editor);
  const original = await surface.evaluate(el => el.textContent);
  await surface.focus();
  await page.keyboard.press("Control+End");
  await page.waitForTimeout(350);
  await surface.evaluate(el => {
    window.frameDelays = [];
    const record = () => {
      const start = performance.now();
      requestAnimationFrame(() => window.frameDelays.push(performance.now() - start));
    };
    el.addEventListener("beforeinput", record, true);
    window.stopRecording = () => el.removeEventListener("beforeinput", record, true);
  });
  for (let i = 0; i < 26; i++) {
    await page.keyboard.insertText("山");
    await page.waitForTimeout(80);
  }
  await page.waitForFunction(() => window.frameDelays.length >= 26);
  const inputMs = await page.evaluate(() => {
    window.stopRecording();
    return window.frameDelays.slice(2);
  });
  assert.equal(inputMs.length, 24);
  const saveMs = [];
  for (let i = 0; i < 5; i++) {
    if (i) await page.keyboard.insertText("河");
    await page.locator(".statusbar-save.dirty").waitFor();
    const start = performance.now();
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => document.querySelector(".statusbar-save.saved") !== null);
    saveMs.push(round(performance.now() - start));
    const zip = await JSZip.loadAsync(await fs.readFile(file), { checkCRC32: true });
    const saved = JSON.parse(await zip.file("document.json").async("string"));
    assert.equal(saved.title, sample.title);
    assert.equal((saved.html.match(/<p\b/g) || []).length, sample.paragraphs);
    // The performance samples contain only paragraphs of unescaped Chinese text.
    assert.equal(saved.html.replace(/<[^>]*>/g, "") === original + "山".repeat(26) + "河".repeat(i),
      true, "Saved text diverged from the full input");
    await page.waitForTimeout(150);
  }
  assert.equal(await surface.evaluate(el => el.textContent.length), sample.chars + 30);
  return { inputMs: inputMs.map(round), saveMs };
}

async function measure(sample, out, run, pass) {
  const work = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "paperwriter-baseline-"));
  const profile = path.join(work, "profile");
  const file = path.join(work, sample.file);
  let app;
  try {
    await fs.mkdir(profile);
    await fs.copyFile(path.join(out, "samples", sample.file), file);
    await writeJson(path.join(profile, "filesystem-access.json"), { version: 1, roots: [], documents: [file] });
    const start = performance.now();
    app = await electron.launch({
      executablePath: desktop("electron"), cwd: desktopRoot, args: [desktopRoot, file],
      env: { ...process.env, PAPERWRITER_FRONTEND_URL: "", PAPERWRITER_SMOKE_TEST: "1",
        PAPERWRITER_SMOKE_USER_DATA_DIR: profile }, timeout: 60000,
    });
    const page = await app.firstWindow({ timeout: 60000 });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(15000);
    await page.waitForFunction(({ title, chars, editor }) => {
      const body = document.querySelector(editor);
      return document.querySelector(".canvas.active-pane .paper-title-input")?.value === title
        && body?.isContentEditable && (chars ? body.textContent.length === chars
          : body.textContent.includes("两张地图之间"));
    }, { title: sample.title, chars: sample.chars, editor }, { timeout: 20000 }).catch(async error => {
      console.error(await page.evaluate(selector => ({
        editable: document.querySelector(selector)?.isContentEditable,
        length: document.querySelector(selector)?.textContent.length,
        hasTitle: !!document.querySelector(".canvas.active-pane .paper-title-input"),
        dialog: document.querySelector("[role=dialog] h2")?.textContent,
      }), editor));
      throw error;
    });
    const launchMs = round(performance.now() - start);
    assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), profile);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(1000);
    const memory = await app.evaluate(({ app }) => app.getAppMetrics().map(m => ({
      type: m.type, workingSetKiB: m.memory.workingSetSize,
    })));
    const result = { run, launchMs, memory, workingSetMiB: round(
      memory.reduce((total, m) => total + m.workingSetKiB, 0) / 1024,
    ) };
    result.tabsBeforeEdits = await page.locator(".group-tab:not(.add)").evaluateAll(tabs => tabs.map(tab => ({
      title: tab.querySelector(".group-tab-title")?.textContent,
      dirty: !!tab.querySelector(".group-tab-dot"), active: tab.classList.contains("active"),
    })));
    if (pass === 2) await captureViews(page, out);
    if (sample.chars) Object.assign(result, await exercise(page, file, sample));
    if (pass < 2 && result.tabsBeforeEdits.some(tab => tab.dirty)) {
      // Observe a native close without accepting or discarding any draft.
      await page.getByRole("tab", { name: "结构", exact: true }).click();
      await page.locator(".status-toast").waitFor({ state: "hidden" });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ timeout: 5000 });
      result.closePrompt = await dialog.innerText();
      if (!pass) await page.screenshot({ path: path.join(out, "06-close.png"), scale: "css", animations: "disabled" });
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
    } else if (pass < 2) {
      const exited = new Promise(resolve => app.process().once("exit", resolve));
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(error => {
        if (!/closed|destroyed/i.test(error.message)) throw error;
      });
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Clean window did not close")), 10000);
        });
        assert.equal(await Promise.race([exited, timeout]), 0);
        result.closedWithoutPrompt = true;
        app = null;
      } finally {
        clearTimeout(timer);
      }
    }
    assert.deepEqual(errors, []);
    return result;
  } finally {
    // The comparison pane contains a disposable unsaved draft. Skip its close dialog.
    if (app) await app.evaluate(({ app }) => app.exit(0)).catch(error => {
      if (!/closed|destroyed/i.test(error.message)) throw error;
    });
    if (path.dirname(work) === await fs.realpath(os.tmpdir()) && await fs.realpath(work) === work) {
      await fs.rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }
}

async function main() {
  const root = path.resolve("output/baseline");
  await fs.mkdir(root, { recursive: true });
  const out = await fs.mkdtemp(path.join(root, "desktop-"));
  console.log(out);
  const samples = await createSamples(path.join(out, "samples"));
  if (process.argv.includes("--samples-only")) return;
  await fs.access(path.resolve("apps/writer/frontend/dist/index.html"));
  const report = {
    started: new Date(), node: process.version, os: [os.platform(), os.release(), os.arch()],
    electron: desktop("electron/package.json").version, playwright: frontend("playwright/package.json").version,
    runs: [],
  };
  const runs = process.argv.includes("--startup-only")
    ? ["article", "article"]
    : ["article", "article", "article", "short", "medium", "long", "dense", "book"];
  for (const run of runs) {
    const result = await measure(samples[run], out, run, report.runs.length);
    report.runs.push(result);
    console.log(run, result.launchMs, result.workingSetMiB, result.saveMs || "");
    await writeJson(path.join(out, "desktop.json"), report);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
