const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const JSZip = require("jszip");
const { DOCUMENT_SCHEMA_VERSION } = require("./document-model.cjs");
const { REVISION_CONFLICT_CODE } = require("./document-revision.cjs");
const { atomicWriteFile } = require("./document-storage.cjs");
const { openSession } = require("./test-support/storage-session.cjs");

const id = "11111111-1111-4111-8111-111111111111";
const original = { version: 3, documentId: id, title: "信笺", author: "作者", html: "<p>原文</p>" };
const edited = { ...original, html: "<p>修改后🖋</p>" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR42mNkYPj/n4GBgQEABQAB/WTN8QAAAABJRU5ErkJggg==", "base64");

async function setup(t, options) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "paperwriter-fault-"));
  const file = path.join(root, "信笺.letterpaper");
  let session;
  t.after(async () => {
    await session?.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  async function restart() {
    await session?.close();
    session = await openSession(root, options);
    return session;
  }
  return { file, root, session: await restart(), restart };
}

async function makeArchive(file, document, image = false) {
  const zip = new JSZip();
  zip.file("document.json", JSON.stringify(document));
  if (image) zip.file("assets/fixture.png", png);
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  await fs.writeFile(file, bytes);
  return bytes;
}

async function readArchive(file) {
  const zip = await JSZip.loadAsync(await fs.readFile(file), { checkCRC32: true });
  return JSON.parse(await zip.file("document.json").async("string"));
}

for (const version of [1, 2, 3]) {
  test(`v${version} archive keeps text, identity, asset bytes and original backup through migration and restart`, async (t) => {
    const { session, file, root, restart } = await setup(t);
    const source = version === 1 ? path.join(root, "旧版.paperdoc") : file;
    const bytes = await makeArchive(source, {
      ...original, version, documentId: version < 3 ? undefined : id,
      html: '<p>中文🖋</p><img src="assets/fixture.png">',
    }, true);
    const loaded = await session.loadPaperDocument(source);
    assert.equal(loaded.version, DOCUMENT_SCHEMA_VERSION);
    assert.match(loaded.documentId, /^[\da-f-]{36}$/i);
    if (version === 3) assert.equal(loaded.documentId, id);
    const backup = await session.preservePreV2MigrationBackup(source);
    if (version < DOCUMENT_SCHEMA_VERSION) assert.deepEqual(await fs.readFile(backup), bytes);
    else assert.equal(backup, "");
    await session.savePaperDocument(source, loaded);
    const raw = await readArchive(source);
    assert.equal(raw.version, DOCUMENT_SCHEMA_VERSION);
    assert.match(raw.html, /src="assets\//);
    const next = await restart();
    const doc = await next.loadPaperDocument(source);
    assert.equal(doc.documentId, loaded.documentId);
    assert.equal(doc.title, original.title);
    assert.equal(doc.author, original.author);
    assert.ok(doc.html.startsWith("<p>中文🖋</p>"));
    const response = await next.serve(new Request(/src="([^"]+)"/.exec(doc.html)[1]));
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    if (backup) assert.deepEqual(await fs.readFile(backup), bytes);
  });
}

test("a future archive opens read-only and cannot be rewritten or downgraded", async (t) => {
  const { file, session } = await setup(t);
  const bytes = await makeArchive(file, { ...original, version: DOCUMENT_SCHEMA_VERSION + 1, unknown: [42] });
  const loaded = await session.loadPaperDocument(file);
  assert.equal(loaded._readOnlyFutureSchema, true);
  await assert.rejects(session.savePaperDocument(file, loaded), /只读/);
  assert.deepEqual(await fs.readFile(file), bytes);
});

test("a partial write leaves the old archive intact and the same queue accepts a retry", async (t) => {
  let fail = true;
  const { file, root, session } = await setup(t, {
    atomicWriteFile: (target, bytes) => atomicWriteFile(target, bytes, {
      fsApi: {
        ...fs,
        async open(name, flags) {
          const handle = await fs.open(name, flags);
          if (!fail) return handle;
          return {
            close: () => handle.close(),
            async writeFile(buffer) {
              await handle.writeFile(buffer.subarray(0, 32));
              throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
            },
          };
        },
      },
    }),
  });
  const initial = await makeArchive(file, original);
  await assert.rejects(session.savePaperDocument(file, edited), { code: "ENOSPC" });
  assert.deepEqual(await fs.readFile(file), initial);
  assert.deepEqual((await fs.readdir(root)).filter((name) => name.endsWith(".tmp")), []);
  fail = false;
  await session.savePaperDocument(file, edited);
  assert.equal((await readArchive(file)).html, edited.html);
});

for (const boundary of ["before", "after"]) {
  test(`abrupt exit ${boundary} atomic rename leaves a readable archive and a recoverable draft`, async (t) => {
    const { file, root, session, restart } = await setup(t);
    const bytes = await makeArchive(file, original);
    await session.saveAutosave(edited);
    await session.close();
    const result = spawnSync(process.execPath, [
      path.join(__dirname, "test-support/interrupt-save.cjs"), boundary,
    ], { cwd: root, encoding: "utf8", timeout: 15000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, boundary === "before" ? 71 : 72, result.stderr);
    const next = await restart();
    const expected = boundary === "before" ? original : edited;
    if (boundary === "before") assert.deepEqual(await fs.readFile(file), bytes);
    assert.equal((await readArchive(file)).html, expected.html);
    assert.equal((await next.loadPaperDocument(file)).html, expected.html);
    const recovered = await next.loadAutosave();
    assert.equal(recovered.document.html, edited.html);
    assert.equal(recovered.document.documentId, id);
    await next.savePaperDocument(file, recovered.document);
    assert.equal((await readArchive(file)).html, edited.html);
  });
}

test("external replacement during packaging wins even when the competing archive has the same size", async (t) => {
  const { file, session } = await setup(t);
  const first = await makeArchive(file, original);
  const { diskRevision } = await session.loadPaperDocumentSnapshot(file);
  let external;
  await assert.rejects(session.savePaperDocument(file, edited, {
    async validateTarget(target) {
      await session.assertDiskRevision(target, diskRevision);
      if (!external) external = await makeArchive(target, { ...original, html: "<p>外部</p>" });
    },
  }), { code: REVISION_CONFLICT_CODE });
  assert.equal(external.length, first.length);
  assert.deepEqual(await fs.readFile(file), external);
});

test("corrupt archives and missing media do not poison a later good open or save", async (t) => {
  const { session, file } = await setup(t);
  const good = await makeArchive(file, original);
  await fs.writeFile(file, good.subarray(0, 12));
  await assert.rejects(session.loadPaperDocument(file), /压缩包/);
  const damaged = await makeArchive(file, { ...original, html: '<p>文字</p><img src="assets/missing.png">' });
  const doc = await session.loadPaperDocument(file);
  assert.match(doc.html, /文字/);
  const response = await session.serve(new Request(/src="([^"]+)"/.exec(doc.html)[1]));
  assert.equal(response.status, 404);
  await assert.rejects(session.savePaperDocument(file, doc));
  assert.deepEqual(await fs.readFile(file), damaged);
  await fs.writeFile(file, good);
  assert.equal((await session.loadPaperDocument(file)).html, original.html);
  await session.savePaperDocument(file, edited);
  assert.equal((await readArchive(file)).html, edited.html);
});

test("queued edits and autosaves stay with the right document across a fresh session", async (t) => {
  const { root, session, restart } = await setup(t);
  const files = ["甲", "乙"].map((name) => path.join(root, name + ".letterpaper"));
  const writes = [];
  for (let i = 0; i < 12; i += 1) {
    const doc = { ...original, title: "文档" + i % 2, html: "<p>版本" + i + "</p>" };
    writes.push(session.savePaperDocument(files[i % 2], doc), session.saveAutosaveTab(doc, "tab-" + i % 2));
  }
  const saved = await Promise.all(writes);
  const next = await restart();
  for (let i = 0; i < 2; i += 1) {
    const expected = "<p>版本" + (10 + i) + "</p>";
    assert.equal((await next.loadPaperDocument(files[i])).html, expected);
    assert.equal((await next.loadPaperDocument(saved[2 * i + 1].path)).html, expected);
  }
});
