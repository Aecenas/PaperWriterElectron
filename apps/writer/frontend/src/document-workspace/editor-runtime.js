// One weak entry per pane. A change of document invalidates the previous
// serialization, including documents still referenced by undo history.
export function createPaneReaders(editorRef) {
  let cache = new WeakMap();
  function read(method, fallback) {
    const editor = editorRef.current;
    const doc = editor?.state?.doc;
    if (!doc || editor.isDestroyed) return fallback;
    if (!cache.has(doc)) cache = new WeakMap([[doc, {}]]);
    const entry = cache.get(doc);
    if (!Object.hasOwn(entry, method)) entry[method] = editor[method]();
    return entry[method];
  }
  return {
    readHtml: () => read("getHTML", undefined),
    readText: () => read("getText", undefined),
    readEditorJson: () => read("getJSON", null),
  };
}

const INACTIVE_JSON_CACHE_BYTES = 32 * 1024 * 1024;

function limitInactiveJson(tabs, liveSnapshots) {
  let remaining = INACTIVE_JSON_CACHE_BYTES;
  return tabs.map((tab) => {
    if (!tab.editorJson || liveSnapshots.has(tab.id) || !tab.document?.html) return tab;
    const bytes = tab.editorJsonBytes || defaultEstimateSerializedBytes(tab.editorJson);
    if (bytes > remaining) return { ...tab, editorJson: null, editorJsonBytes: 0 };
    remaining -= bytes;
    return tab;
  });
}

function readPaneValue(pane, method, fallback = null) {
  return typeof pane?.[method] === "function" ? pane[method]() : fallback;
}

function readLiveRevision(revisionPort, tabId) {
  const revision = revisionPort?.readLiveRevision?.(tabId);
  return Math.max(0, Math.floor(Number(revision) || 0));
}

function defaultEstimateSerializedBytes(value) {
  if (!value) return 0;
  try {
    const text = JSON.stringify(value);
    if (!text) return 0;
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(text).byteLength;
    }
    return text.length * 2;
  } catch {
    return 0;
  }
}

export function serializePaneDocument({
  inferTitle = () => "未命名信笺",
  letterTemplates,
  liveUpdatedAt,
  normalizeDocument = (document) => document,
  pane,
  sourceDocument,
  stripDerivedHtml = (html) => html,
} = {}) {
  const source = sourceDocument || {};
  const html = stripDerivedHtml(
    readPaneValue(pane, "readHtml", "") || source.html || "<p></p>",
  );
  const title = typeof source.title === "string"
    ? source.title.trim()
    : inferTitle(readPaneValue(pane, "readText", "") || "");
  const comments = typeof pane?.readComments === "function"
    ? pane.readComments(source.comments)
    : source.comments;

  return normalizeDocument({
    ...source,
    title,
    html,
    comments,
    updatedAt: liveUpdatedAt || source.updatedAt,
  }, letterTemplates);
}

export function captureLivePaneSnapshots({
  activeDocument,
  activeTabId,
  currentDirty = false,
  currentPath = "",
  includeEditorJson = false,
  mainPane,
  rightPane,
  rightTabId = "",
  runtimePort,
} = {}) {
  const liveSnapshots = new Map();
  const activeUsesRightPane = rightTabId === activeTabId
    && runtimePort?.readEditorSource?.(activeTabId) === "right";
  const activePane = activeUsesRightPane ? rightPane : mainPane;
  const serializedActiveDocument = readPaneValue(
    activePane,
    "serializeDocument",
    null,
  ) || activeDocument;

  liveSnapshots.set(activeTabId, {
    document: serializedActiveDocument,
    path: currentPath,
    dirty: currentDirty,
    editorJson: includeEditorJson
      ? (readPaneValue(activePane, "readEditorJson", null) || null)
      : undefined,
    scrollState: readPaneValue(activePane, "readScrollState", null),
  });

  if (rightTabId && rightTabId !== activeTabId) {
    const rightDocument = readPaneValue(rightPane, "serializeDocument", null);
    if (rightDocument) {
      liveSnapshots.set(rightTabId, {
        document: rightDocument,
        dirty: Boolean(runtimePort?.isDirty?.(rightTabId)),
        editorJson: includeEditorJson
          ? (readPaneValue(rightPane, "readEditorJson", null) || null)
          : undefined,
        scrollState: readPaneValue(rightPane, "readScrollState", null),
        selectionState: readPaneValue(rightPane, "readSelectionState", null),
      });
    }
  }

  return liveSnapshots;
}

export function mergeLivePaneSnapshots({
  estimateSerializedBytes = defaultEstimateSerializedBytes,
  includeEditorJson = false,
  liveSnapshots = new Map(),
  revisionPort,
  tabs = [],
} = {}) {
  const merged = tabs.map((tab) => {
    const live = liveSnapshots.get(tab.id);
    if (!live) {
      return {
        ...tab,
        snapshotRevision: readLiveRevision(revisionPort, tab.id),
      };
    }
    const nextEditorJson = includeEditorJson
      ? (live.editorJson || tab.editorJson)
      : tab.editorJson;
    return {
      ...tab,
      ...live,
      path: live.path ?? tab.path,
      title: live.document?.title || "未命名信笺",
      editorJson: nextEditorJson,
      editorJsonBytes: includeEditorJson
        && (nextEditorJson !== tab.editorJson || !tab.editorJsonBytes)
        ? estimateSerializedBytes(nextEditorJson)
        : tab.editorJsonBytes,
      snapshotRevision: readLiveRevision(revisionPort, tab.id),
    };
  });
  return includeEditorJson ? limitInactiveJson(merged, liveSnapshots) : merged;
}

export function captureDocumentWorkspaceSnapshot({
  estimateSerializedBytes,
  revisionPort,
  tabs,
  ...captureOptions
} = {}) {
  const liveSnapshots = captureLivePaneSnapshots(captureOptions);
  return mergeLivePaneSnapshots({
    estimateSerializedBytes,
    includeEditorJson: Boolean(captureOptions.includeEditorJson),
    liveSnapshots,
    revisionPort,
    tabs,
  });
}

/**
 * @typedef {{tabId: string, html: string, editorJson?: object,
 *   comments?: Array<object>, selectionState?: object, scrollState?: object}} PaneSnapshot
 */
export function createPaneEditorHydrator({
  initialTabId = "",
  normalizeComments = (comments) => comments,
  pane,
  scheduler,
} = {}) {
  if (typeof pane?.replaceContentWithoutHistory !== "function") {
    throw new TypeError("pane.replaceContentWithoutHistory must be a function");
  }
  if (typeof scheduler?.requestFrame !== "function") {
    throw new TypeError("scheduler.requestFrame must be a function");
  }
  if (typeof scheduler?.defer !== "function") {
    throw new TypeError("scheduler.defer must be a function");
  }

  let generation = 0;
  let applying = false;
  let contentTabId = initialTabId;

  return Object.freeze({
    /** @param {PaneSnapshot | null} snapshot */
    hydrate(snapshot, { onFallback, onApplied } = {}) {
      // A missing target intentionally does not advance the generation. The
      // current App returns before starting a hydrate when the split is empty.
      if (!snapshot) return generation;

      generation += 1;
      const runId = generation;
      applying = true;
      contentTabId = "";
      scheduler.requestFrame(() => {
        if (generation !== runId) return;
        const startedAt = scheduler.now?.();
        const html = snapshot.html || "<p></p>";
        let contentSource = snapshot.editorJson ? "json-cache" : "html";
        try {
          pane.replaceContentWithoutHistory(snapshot.editorJson || html);
        } catch (error) {
          contentSource = "html-fallback";
          pane.replaceContentWithoutHistory(html);
          onFallback?.(error);
        }
        if (generation !== runId) return;
        contentTabId = snapshot.tabId || "";
        pane.restoreSelectionWithoutHistory?.(snapshot.selectionState);
        pane.captureSelectionState?.();
        pane.syncComments?.(normalizeComments(snapshot.comments));
        onApplied?.({ contentSource, startedAt });
        scheduler.requestFrame(() => {
          if (generation === runId) {
            pane.restoreScrollState?.(snapshot.scrollState);
          }
        });
        scheduler.defer(() => {
          if (generation === runId) {
            applying = false;
          }
        });
      });
      return runId;
    },

    hasContentFor(tabId) {
      return Boolean(tabId) && contentTabId === tabId;
    },

    isApplying() {
      return applying;
    },

    readGeneration() {
      return generation;
    },
  });
}
