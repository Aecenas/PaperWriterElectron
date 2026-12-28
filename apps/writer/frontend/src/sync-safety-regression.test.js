import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { summarizeSessionTabs } from "./document-workspace/model.js";
import { EMPTY_RECOVERY, recoveryAfterManualSave } from "./document-workspace/recovery-state.js";
import { loadSessionState, saveSessionState, SESSION_STORAGE_KEY } from "./document-workspace/session-state.js";

const source = fs.readFileSync(fileURLToPath(new URL("./App.jsx", import.meta.url)), "utf8");
const sessionControllerSource = fs.readFileSync(
  fileURLToPath(new URL("./document-workspace/document-session-controller.js", import.meta.url)),
  "utf8",
);
const persistenceControllerSource = fs.readFileSync(
  fileURLToPath(new URL("./document-workspace/document-persistence-controller.js", import.meta.url)),
  "utf8",
);

function betweenSource(targetSource, startMarker, endMarker, fromIndex = 0) {
  const start = targetSource.indexOf(startMarker, fromIndex);
  const end = targetSource.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  assert.notEqual(end, -1, `missing marker: ${endMarker}`);
  return targetSource.slice(start, end);
}

function between(startMarker, endMarker, fromIndex = 0) {
  return betweenSource(source, startMarker, endMarker, fromIndex);
}

function ordered(fragment, markers) {
  let previous = -1;
  for (const marker of markers) {
    const current = fragment.indexOf(marker, previous + 1);
    assert.ok(current > previous, `expected marker after previous boundary: ${marker}`);
    previous = current;
  }
}

test("recovery sessions persist the workspace base revision and mark stale restores external", () => {
  const diskRevision = { size: 12, mtimeMs: 34, sha256: "a".repeat(64) };
  assert.deepEqual(summarizeSessionTabs([{
    path: "C:\\letters\\draft.letterpaper",
    recoveryPath: "C:\\recovery\\draft.letterpaper",
    recoverySourcePath: 42,
    diskRevision,
  }]), [{
    path: "C:\\letters\\draft.letterpaper",
    recoveryPath: "C:\\recovery\\draft.letterpaper",
    recoveryId: "",
    recoverySourcePath: "C:\\letters\\draft.letterpaper",
    recoveryBaseRevision: diskRevision,
    temporary: false,
  }]);

  const restore = betweenSource(
    sessionControllerSource,
    "const openRestoredTab",
    "const restoreDocumentsAndGroups",
  );
  ordered(restore, [
    "const recoveryBaseRevision = normalizeSessionDiskRevision(",
    "logicalRevision = await documentIoPort.getDocumentRevision(logicalPath)",
    "const currentDiskRevision = normalizeSessionDiskRevision(",
    "const externalChanged = Boolean(logicalPath",
  ]);
  assert.match(restore, /!sourceMatches\s*\|\|\s*!recoveryBaseRevision\s*\|\|\s*!sameDiskRevision\(currentDiskRevision, recoveryBaseRevision\)/s);
  assert.match(restore, /diskRevision:\s*recoveryBaseRevision/);
  assert.match(restore, /externalChanged/);
  const sessionComposition = between(
    "const documentSessionController = useMemo(",
    "documentSessionControllerRef.current = documentSessionController",
  );
  assert.match(
    sessionComposition,
    /getDocumentRevision: \(path\) => bridge\.getDocumentRevision\?\.\(path\)/,
  );
  assert.match(source, /const restoreOperation = documentSessionController\.beginRestore\(\)/);
  assert.match(source, /const activeWorkPersistenceState = deriveTabPersistenceState\(/);
  assert.match(source, /persistenceState=\{activeWorkPersistenceState\}/);
  assert.match(source, /externalVersion=\{Boolean\(activeWorkTab\?\.externalChanged\)\}/);

  const recoveryAutosave = betweenSource(
    persistenceControllerSource,
    "const runRecoveryAutosave = async",
    "const flushDirtyWorkspaceTabs = async",
  );
  assert.match(
    recoveryAutosave,
    /baseRevision:\s*normalizeSessionDiskRevision\(\s*revisionPort\.readDiskRevision\(tab\.id\)\s*\|\|\s*tab\.diskRevision,\s*\)/,
  );
  assert.match(recoveryAutosave, /recoverySourcePath:\s*update\.sourcePath/);
  assert.match(recoveryAutosave, /recoveryBaseRevision:\s*update\.baseRevision/);
  assert.match(recoveryAutosave, /appliedUpdates\.forEach\(\(update, tabId\)/);
  assert.match(recoveryAutosave, /sessionStatePort\.commitSessionPatch\(\{[\s\S]*tabs:\s*summarizeSessionTabs\(nextTabs\)/);
});

test("a manual save that races with continued editing keeps a fresh recovery cache", () => {
  const save = betweenSource(
    persistenceControllerSource,
    "const save = async",
    "const closeTab = async",
  );
  assert.match(save, /const unchanged = \(\s*revisionPort\.readLiveRevision\(targetTab\.id\) === revision\s*\)/);
  assert.match(save, /const latestSnapshot = unchanged\s*\? readDocuments\(\)\.tabs\s*:\s*snapshotTabs\(\{ includeEditorJson: true \}\)/);
  assert.match(save, /mergePersistedDocumentIdentity\(\s*latestTargetTab\.document \|\| nextDocument,\s*savedDocument,\s*\)/);
  assert.match(save, /if \(unchanged\) \{\s*dirtyPort\.markClean\(targetTab\.id\);\s*dirtyPort\.commitRecoveryRevision\(targetTab\.id, null\);\s*\} else \{[\s\S]*documentIoPort\.saveTempDocument\?\.\([\s\S]*livePersistedDocument/s);
  assert.match(save, /recoveryAfterManualSave\(tab,\s*\{[\s\S]*?recoveryRevision: latestTargetTab\.snapshotRevision/);
  assert.match(save, /dirty:\s*!unchanged/);
  assert.match(save, /const recoveryCleaned = unchanged\s*\? await deleteRecoveryBestEffort[\s\S]*:\s*true/);
});

test("successful workspace writes advance diskRevision before any stale-snapshot early exit", () => {
  const save = betweenSource(
    persistenceControllerSource,
    "const save = async",
    "const closeTab = async",
  );
  ordered(save, [
    "revisionPort.commitDiskRevision(",
    "if (unchanged) {",
  ]);

  const flush = betweenSource(
    persistenceControllerSource,
    "const flushDirtyWorkspaceTabs = async",
    "const startLifecycle = ({ resolveController } = {}) =>",
  );
  ordered(flush, [
    "revisionPort.commitDiskRevision(tab.id, result.diskRevision)",
    "if (!snapshotRevisionIsCurrent(tab, revisionPort)) continue",
    "dirtyPort.markClean(tab.id)",
  ]);
  assert.match(flush, /diskRevision:\s*result\.diskRevision/);
  assert.match(flush, /\.\.\.EMPTY_RECOVERY/);
});

test("recovery after Save As uses the snapshot actually written and keeps older recovery on failure", () => {
  const oldBase = { size: 10, mtimeMs: 31, sha256: "a".repeat(64) };
  const diskRevision = { size: 19, mtimeMs: 42, sha256: "b".repeat(64) };
  const prior = {
    recoveryId: "old", recoveryPath: "old.tmp", recoverySourcePath: "old.letterpaper",
    recoveryBaseRevision: oldBase, recoveryRevision: 2, recoveredTemporary: true,
  };
  const tab = { ...prior, id: "a", snapshotRevision: 6 };
  const result = { path: "new.letterpaper", diskRevision };
  const saved = recoveryAfterManualSave(tab, {
    result, recoveryWrite: { recoveryId: "new", path: "new.tmp" }, recoveryRevision: 5,
  });
  assert.deepEqual(saved, {
    recoveryId: "new", recoveryPath: "new.tmp", recoverySourcePath: result.path,
    recoveryBaseRevision: diskRevision, recoveryRevision: 5, recoveredTemporary: true,
  });
  assert.deepEqual(recoveryAfterManualSave(tab, { result, recoveryWrite: null }), prior);
  assert.equal(recoveryAfterManualSave(tab, { unchanged: true, result }), EMPTY_RECOVERY);
  assert.deepEqual(EMPTY_RECOVERY, {
    recoveryId: "", recoveryPath: "", recoverySourcePath: "", recoveryBaseRevision: null,
    recoveryRevision: null, recoveredTemporary: false,
  });
});

test("session read and write retain the same allowlisted fields and no live editor data", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  });
  const data = new Map();
  globalThis.window = { localStorage: {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  } };
  const base = { size: 2, mtimeMs: 12, sha256: "a".repeat(64) };
  const input = {
    folderPath: "work", activePath: "draft.tmp", workspaceGroups: { version: 3 },
    tabs: [null, { path: 17 }, {
      recoveryPath: "draft.tmp", recoverySourcePath: "old", temporary: true,
      recoveryBaseRevision: base, editorJson: { private: true }, document: { html: "private" },
    }],
  };
  data.set(SESSION_STORAGE_KEY, JSON.stringify(input));
  const expected = {
    ...input,
    tabs: [{
      path: "", recoveryId: "", recoveryPath: "draft.tmp", temporary: true,
      recoverySourcePath: "old", recoveryBaseRevision: base,
    }],
  };
  assert.deepEqual(loadSessionState(), expected);
  saveSessionState(input);
  const { updatedAt, ...written } = JSON.parse(data.get(SESSION_STORAGE_KEY));
  assert.ok(Number.isFinite(Date.parse(updatedAt)));
  assert.deepEqual(written, expected);
  assert.deepEqual(loadSessionState(), expected);
});
