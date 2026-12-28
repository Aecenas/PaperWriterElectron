// Run with Node 24 from the repository root. Emits JSON to stdout.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");
const root = path.resolve("apps/writer");
const frontend = createRequire(path.join(root, "frontend/package.json"));
const { parse } = frontend("@babel/parser");

function sources(folder) {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const file = folder + "/" + entry.name;
    if (entry.isDirectory()) {
      return folder === "electron" && entry.name !== "preload-src" ? [] : sources(file);
    }
    return entry.isFile() && /\.(?:js|jsx|cjs|mjs|css)$/.test(file)
      && !/\.test\./.test(file) && file !== "electron/preload.cjs" ? [file] : [];
  });
}

const files = [...sources("frontend/src"), ...sources("electron")].sort();
const graph = new Map(files.filter(f => !f.endsWith(".css")).map(f => [f, new Set()]));
const unresolved = [];
const sizes = [];
const functions = [];
const duplicates = new Map();
const branches = new Set([
  "IfStatement", "ConditionalExpression", "LogicalExpression", "ForStatement", "ForInStatement",
  "ForOfStatement", "WhileStatement", "DoWhileStatement", "CatchClause",
]);

function dependency(file, request) {
  if (!request?.startsWith(".")) return;
  const target = path.posix.join(path.posix.dirname(file), request.split(/[?#]/)[0]);
  if (path.posix.extname(target) && !/\.(?:js|jsx|cjs|mjs)$/.test(target)) return;
  for (const suffix of ["", ".js", ".jsx", ".cjs", "/index.js", "/index.jsx", "/index.cjs"]) {
    if (graph.has(target + suffix)) return graph.get(file).add(target + suffix);
  }
  unresolved.push({ file, request });
}

function scan(file) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  sizes.push({ file, lines: source.trimEnd().split("\n").length });
  if (!graph.has(file)) return;
  const ast = parse(source, { sourceType: "unambiguous", plugins: ["jsx"], tokens: true });
  const tokens = ast.tokens.filter(t => typeof t.type !== "string"); // Ignore comments
  const tokenIndex = new Map(tokens.map((t, i) => [t.start, i]));

  function walk(node, parent, scope) {
    if (!node || typeof node.type !== "string") return;
    if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type)) {
      dependency(file, node.source?.value);
    }
    if (node.type === "CallExpression" && (node.callee.name === "require" || node.callee.type === "Import")) {
      dependency(file, node.arguments[0]?.value);
    }
    if (node.type === "ImportExpression") dependency(file, node.source.value);

    if (/^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod|ClassPrivateMethod)$/.test(node.type)) {
      scope = {
        file, line: node.loc.start.line,
        name: node.id?.name || node.key?.name || parent?.id?.name || parent?.key?.name
          || parent?.callee?.name || "(anonymous)",
        lines: node.loc.end.line - node.loc.start.line + 1, complexity: 1,
      };
      functions.push(scope);
      // Compare whole function bodies, including literals and nested functions.
      const index = tokenIndex.get(node.body.start);
      if (index !== undefined && tokens[index + 79]?.end <= node.body.end) {
        const body = [];
        for (let i = index; tokens[i]?.end <= node.body.end; i++) {
          body.push(source.slice(tokens[i].start, tokens[i].end));
        }
        const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
        if (!duplicates.has(hash)) duplicates.set(hash, { tokens: body.length, locations: [] });
        duplicates.get(hash).locations.push(scope);
      }
    } else if (scope && (branches.has(node.type) || (node.type === "SwitchCase" && node.test))) {
      scope.complexity++;
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) walk(item, node, scope);
      } else if (child?.type) walk(child, node, scope);
    }
  }
  walk(ast.program);
}
files.forEach(scan);

// Tarjan strongly connected components. Self references count as cycles.
const low = new Map(), order = new Map(), active = new Set(), stack = [], cycles = [];
function visit(file) {
  low.set(file, order.size);
  order.set(file, order.size);
  active.add(file);
  stack.push(file);
  for (const next of graph.get(file)) {
    if (!order.has(next)) {
      visit(next);
      low.set(file, Math.min(low.get(file), low.get(next)));
    } else if (active.has(next)) {
      low.set(file, Math.min(low.get(file), order.get(next)));
    }
  }
  if (low.get(file) !== order.get(file)) return;
  const group = [];
  do {
    const item = stack.pop();
    active.delete(item);
    group.push(item);
  } while (group.at(-1) !== file);
  if (group.length > 1 || graph.get(file).has(file)) cycles.push(group.sort());
}
for (const file of graph.keys()) if (!order.has(file)) visit(file);

const report = {
  parser: frontend("@babel/parser/package.json").version,
  sizes: sizes.sort((a, b) => b.lines - a.lines),
  functions: functions.length,
  complex: functions.filter(f => f.complexity >= 20).sort((a,b) => b.complexity - a.complexity),
  clones: [...duplicates.values()].filter(g => g.locations.length > 1).sort((a,b) => b.tokens - a.tokens),
  cycles, unresolved,
  dependencies: Object.fromEntries([...graph].map(([file, next]) => [file, [...next].sort()])),
};
console.log(JSON.stringify(report, null, 2));
