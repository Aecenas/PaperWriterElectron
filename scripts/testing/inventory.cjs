// Run from any directory with the two project dependency trees installed.
// Node executes the suites. Playwright only enumerates tests, without a server.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "../..");
const frontend = path.join(root, "apps/writer/frontend");
const electron = path.join(root, "apps/writer/electron");
const frontendRequire = createRequire(path.join(frontend, "package.json"));
const { parse } = frontendRequire("@babel/parser");
const { pathToFileURL } = require("node:url");
const reporter = pathToFileURL(path.join(__dirname, "case-reporter.cjs")).href;
const relative = (file) => path.relative(root, file).split(path.sep).join("/");
const cases = [];
const sites = new Map();

function command(cwd, args) {
  return execFileSync(process.execPath, args, {
    cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

// Track test declarations that actually reference source text. An assertion
// matching an error message or an exported document is not a source check.
function sourceSites(file) {
  if (sites.has(file)) return sites.get(file);
  const source = fs.readFileSync(file, "utf8");
  const ast = parse(source, { sourceType: "unambiguous", plugins: ["jsx"] });
  const bindings = new Map();
  const tests = new Map();
  const code = (node) => source.slice(node.start, node.end);
  function collect(node, top = true) {
    if (!node?.type) return;
    if (node.type === "CallExpression" && node.callee?.name === "test") {
      const { line, column } = node.loc.start;
      tests.set(line + ":" + (column + 1), code(node.arguments.at(-1)));
      return;
    }
    if (top && node.type === "VariableDeclarator" && node.init) {
      const identifiers = node.id.type === "ArrayPattern" ? node.id.elements : [node.id];
      for (const id of identifiers) if (id?.name) bindings.set(id.name, code(node.init));
    }
    if (top && node.type === "FunctionDeclaration") bindings.set(node.id.name, code(node.body));
    const next = top && !node.type.includes("Function");
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach((value) => collect(value, next));
      else if (child?.type) collect(child, next);
    }
  }
  collect(ast.program);
  const hasSourceRead = (text) => (
    /\breadAppStyles(?:Sync)?\s*\(|\breadSource(?:Sync)?\s*\(/.test(text)
    || /\breadFile(?:Sync)?\s*\(\s*(?:new URL\(|fileURLToPath\(|path\.(?:join|resolve)\(\s*__dirname(?!,\s*["'][^"']*\.generated\.json)|modulePath\b|[\w$]+Url\b)/.test(text)
    || /\breadFile(?:Sync)?\s*\(\s*["'][^"']+\.(?:[cm]?jsx?|css|ya?ml)["']/.test(text)
  );
  const sources = new Set();
  function usesSource(text) {
    return hasSourceRead(text) || (text.match(/\b[A-Za-z_$][\w$]*/g) || []).some((id) => sources.has(id));
  }
  for (let count = -1; count !== sources.size;) {
    count = sources.size;
    for (const [id, text] of bindings) if (usesSource(text)) sources.add(id);
  }
  const checks = new Set([...tests].filter(([, text]) => usesSource(text)).map(([key]) => key));
  sites.set(file, checks);
  return checks;
}

function classify(entry) {
  const { file, line, column } = entry;
  const name = path.basename(file);
  if (sourceSites(file).has(line + ":" + column)) return "source";
  if (/(?:-ipc|ipc-registrar|feature-ipc-contract|preload-contract|packaging-contract|-protocol|bridge-browser-capabilities|module-graph|style-bundle-contract)\.test\./.test(name)
    || /\b(?:contract|IPC|preload|wire format|schema|API surface|interface)\b/i.test(entry.name)) return "contract";
  return "behavior";
}

function nodeCases(cwd, args) {
  const lines = command(cwd, ["--test", "--test-reporter=" + reporter, ...args]).trim().split(/\r?\n/);
  for (const line of lines) {
    const item = JSON.parse(line);
    if (item.skip || item.todo) throw new Error("Unexecuted test: " + item.name);
    cases.push({ kind: classify(item), file: relative(item.file), line: item.line, column: item.column, name: item.name });
  }
}

function addBrowserTests(suite, testDir) {
  for (const spec of suite.specs || []) {
    for (const test of spec.tests) {
      cases.push({ kind: "behavior", file: relative(path.resolve(testDir, spec.file)),
        line: spec.line, name: spec.title, project: test.projectName });
    }
  }
  for (const child of suite.suites || []) addBrowserTests(child, testDir);
}

nodeCases(frontend, ["src/**/*.test.js"]);
const desktopTests = fs.readdirSync(electron).filter((name) => name.endsWith(".test.cjs")).sort();
const isolated = "research-search-worker.test.cjs";
nodeCases(electron, ["--test-concurrency=1", ...desktopTests.filter((name) => name !== isolated)]);
if (desktopTests.includes(isolated)) nodeCases(electron, [isolated]);
for (const config of ["playwright.config.js", "playwright.visual.config.js"]) {
  const browser = JSON.parse(command(frontend, [
    frontendRequire.resolve("@playwright/test/cli"), "test", "--list", "--reporter=json", "--config=" + config,
  ]));
  addBrowserTests(browser, browser.config.rootDir);
}
const totals = {};
for (const item of cases) totals[item.kind] = (totals[item.kind] || 0) + 1;
console.log(JSON.stringify({ count: cases.length, totals, cases }, null, 2));
