// Local performance checks. Use the same workstation and a production build.
// Correctness assertions and timings live in the original measurement scripts.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const baseline = require("../../docs/baseline/phase-5-data.json").after;
const root = path.resolve(__dirname, "../..");

function measure(name) {
  const text = execFileSync(process.execPath, [path.join(__dirname, "../baseline", name + ".cjs")], {
    cwd: root, encoding: "utf8", windowsHide: true,
    env: { ...process.env, PW_CYCLES: "60" }, stdio: ["ignore", "pipe", "inherit"],
  });
  if (name === "typing") return JSON.parse(text);
  const directory = text.split(/\r?\n/)[0];
  console.log(name, directory);
  return JSON.parse(fs.readFileSync(path.join(directory, name + ".json"), "utf8")).runs;
}

function checkPerformance({ cpu, renderer, desktop }) {
  const checks = [];
  const limit = (label, value, maximum) => {
    checks.push({ label, value, maximum, pass: Number.isFinite(value) && value >= 0 && value <= maximum });
  };
  function median(values) {
    if (!values?.length || !values.every((v) => Number.isFinite(v) && v >= 0)) return NaN;
    return values.toSorted((a, b) => a - b)[Math.ceil(values.length / 2) - 1];
  }
  function compare(label, sample, reference) {
    const previous = median(reference);
    // Compare medians to avoid failing on a single GC pause or a cold save.
    const max = Math.max(previous + 4, previous * 1.75);
    limit(label, sample?.length === reference.length ? median(sample) : NaN, max);
  }
  for (const expected of baseline.cpu) {
    const run = cpu.find((r) => r.chars === expected.chars && r.paragraphs === expected.paragraphs);
    for (const metric of ["locate", "scan", "stats"]) {
      const ceiling = metric === "stats" ? 0.12 : 0.4;
      limit(metric + "/" + expected.paragraphs, run?.[metric]?.median, ceiling);
    }
  }
  for (const expected of baseline.renderer) {
    const run = renderer.find((r) => r.key === expected.key);
    if (expected.frameMs) {
      compare("input/" + expected.key, run?.frameMs, expected.frameMs);
      limit("dispatch/" + expected.key, run?.totals?.dispatch?.calls, expected.dispatch.calls + 2);
    } else {
      compare("switch/" + expected.key, run?.switchMs, expected.switchMs);
    }
    if (expected.key !== "tabs10") continue;
    const samples = run?.memorySamples;
    const first = samples?.[0];
    const last = samples?.at(-1);
    const reference = expected.memorySamples;
    limit("cycles/missing", samples?.length === reference.length
      && samples.every((s, i) => s.cycle === reference[i].cycle) ? 0 : NaN, 0);
    limit("heap growth/MiB", Math.max(0, last?.heapMiB - first?.heapMiB),
      reference.at(-1).heapMiB - reference[0].heapMiB + 2);
    limit("listener growth", Math.max(0, last?.jsEventListeners - first?.jsEventListeners), 2);
    // Chromium keeps one native paragraph and text node per undo step.
    limit("node growth", Math.max(0, last?.nodes - first?.nodes), last?.cycle * 2 + 32);
  }
  if (desktop) {
    for (const expected of baseline.desktop.filter((row) => row.inputMs)) {
      const run = desktop.find((row) => row.run === expected.run);
      compare("desktop input/" + expected.run, run?.inputMs, expected.inputMs);
      compare("desktop save/" + expected.run, run?.saveMs, expected.saveMs);
    }
  }
  return checks;
}

if (require.main === module) {
  const checks = checkPerformance({
    cpu: measure("typing"), renderer: measure("renderer"),
    desktop: process.argv.includes("--desktop") ? measure("desktop") : null,
  });
  console.table(checks);
  if (checks.some((item) => !item.pass)) process.exitCode = 1;
}

module.exports = { checkPerformance };
