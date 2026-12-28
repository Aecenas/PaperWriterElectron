import assert from "node:assert/strict";
import test from "node:test";
import { bindImmersiveShortcuts, bindWorkspaceShortcuts } from "./controllers/workspace-shortcuts.js";

function shortcuts(overrides = {}) {
  const calls = [];
  const listeners = new Set();
  const host = {
    document: {
      addEventListener(type, listener, capture) {
        assert.equal(type, "keydown");
        assert.equal(capture, true);
        listeners.add(listener);
      },
      removeEventListener(type, listener, capture) {
        assert.equal(type, "keydown");
        assert.equal(capture, true);
        assert.ok(listeners.delete(listener));
      },
      querySelector: () => false,
    },
    CustomEvent: class { constructor(type) { this.type = type; } },
    dispatchEvent(event) { calls.push([event.type]); },
  };
  const record = (name) => (...args) => calls.push([name, ...args]);
  const options = {
    activePane: "right",
    workspaceGroupsRef: { current: {
      primary: { views: [{ kind: "document", viewId: "doc" }], activeViewId: "doc" },
      secondary: { views: [{ kind: "research", viewId: "pdf" }], activeViewId: "pdf" },
    } },
    closeSearch: record("dismiss"),
    openSearch: record("find"),
    handleSave: record("save"),
    handleCloseGroupView: record("close"),
    setImmersive: record("immersive"),
    requestExitAiMode: record("exitAI"),
    setInternalLinkPicker: record("link"),
    ...overrides,
  };
  const unbind = bindWorkspaceShortcuts(host, options);
  const unbindMode = bindImmersiveShortcuts(host, options);
  return {
    host, calls,
    press(key, flags = {}) {
      const event = { key, preventDefault() { this.defaultPrevented = true; }, ...flags };
      for (const handle of listeners) handle(event);
      return Boolean(event.defaultPrevented);
    },
    dispose() {
      unbind();
      unbindMode();
      assert.equal(listeners.size, 0);
    },
  };
}

test("Ctrl+F and Ctrl+W use the focused group and detach on unmount", () => {
  const pdf = shortcuts();
  for (const key of ["f", "h", "w"]) assert.ok(pdf.press(key, { ctrlKey: true }));
  assert.deepEqual(pdf.calls, [["dismiss"], ["paper-pdf-find"], ["close", "secondary", "pdf"]]);
  pdf.dispose();
  assert.equal(pdf.press("f", { ctrlKey: true }), false);
  const doc = shortcuts({ activePane: "main" });
  for (const key of ["F", "h", "w", "s"]) doc.press(key, { metaKey: true, shiftKey: true });
  assert.deepEqual(doc.calls, [
    ["find", "document"], ["find", "document", { replace: true }],
    ["close", "primary", "doc"], ["save", true],
  ]);
  doc.dispose();
});

test("modal dialogs and consumed keys block both shortcut listeners", () => {
  const { press, calls, host, dispose } = shortcuts();
  press("Escape", { target: { closest: () => true } });
  press("s", { ctrlKey: true, defaultPrevented: true });
  host.document.querySelector = () => true;
  for (const key of ["s", "f", "w", "F11", "Escape"]) assert.equal(press(key, { ctrlKey: true }), false);
  assert.deepEqual(calls, []);
  dispose();
});

test("Escape dismisses exactly one layer before falling back to the current mode", () => {
  for (const [flags, expected] of [
    [{ searchMode: "document", internalLinkPicker: {} }, ["dismiss"]],
    [{ internalLinkPicker: {} }, ["link", null]],
    [{}, ["close", "secondary", "pdf"]],
    [{ activePane: "main", aiMode: true }, ["exitAI"]],
    [{ activePane: "main" }, ["immersive", false]],
  ]) {
    const { calls, press, dispose } = shortcuts({ immersiveMode: true, ...flags });
    assert.ok(press("Escape"));
    assert.deepEqual(calls, [expected]);
    dispose();
  }
  const { press, calls, dispose } = shortcuts();
  assert.ok(press("F11"));
  assert.deepEqual(calls, [["immersive", true]]);
  dispose();
});
