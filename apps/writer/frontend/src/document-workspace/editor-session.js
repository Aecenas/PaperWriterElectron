import { DOCUMENT_TITLE_MAX_CHARS } from "../content-limits.js";
import { normalizeDocumentComments } from "../editor-comments.js";
import { estimateSerializedBytes, inferTitle, normalizeDocument } from "./model.js";
import {
  captureDocumentWorkspaceSnapshot,
  createPaneEditorHydrator,
  serializePaneDocument,
} from "./editor-runtime.js";

/**
 * One session per workspace. Both panes share the document and revision ports.
 * Each pane owns its content identity, pending frame and selection. Only
 * serialize when taking a snapshot, never inside TipTap's update callback.
 */
export function createDocumentEditorSession({
  documentStorePort: documents,
  groupStorePort: groups,
  runtime: { dirtyPort, revisionPort, tabRuntimePort },
  mainPane,
  rightPane,
  scheduler,
  readTemplates,
  stripDerivedHtml,
  debugLog,
}) {
  const main = createPaneEditorHydrator({
    initialTabId: documents.read().activeTabId,
    pane: mainPane,
    scheduler,
  });
  const right = createPaneEditorHydrator({
    normalizeComments: normalizeDocumentComments,
    pane: rightPane,
    scheduler,
  });

  const recordTabMutation = (tabId, updatedAt = new Date().toISOString()) => {
    if (!tabId) return false;
    const mutation = revisionPort.recordMutation(tabId, { updatedAt });
    const { activeTabId, dirty, tabs } = documents.read();
    if (tabId === activeTabId && !dirty) documents.commitDirty(true);
    if (mutation.becameDirty || mutation.recoveryBecameStale
      || tabs.some((tab) => tab.id === tabId && tab.recoveryRevision != null)) {
      documents.commitOpenTabs(tabs.map((tab) => (
        tab.id === tabId ? { ...tab, dirty: true, recoveryRevision: null } : tab
      )));
    }
    return mutation.becameDirty;
  };

  const onEditorUpdate = (side, transaction) => {
    if (transaction?.getMeta?.("paperKnowledgeDerived") || transaction?.getMeta?.("paperStructuredDerived")) return;
    const secondary = side === "right";
    if ((secondary ? right : main).isApplying()) return;
    const id = secondary ? groups.read().rightSplitTabId : documents.read().activeTabId;
    if (!id) return;
    tabRuntimePort.setEditorSource(id, side);
    recordTabMutation(id);
  };

  const applyDocument = (input, path = "", dirty = false, options = {}, hideComments = false) => {
    const startedAt = scheduler.now();
    const document = normalizeDocument(input, readTemplates());
    const { activeTabId: tabId } = documents.read();
    tabRuntimePort.setEditorSource(tabId, "main");
    revisionPort.commitLiveUpdatedAt(tabId, document.updatedAt);
    if (dirty) dirtyPort.markDirty(tabId);
    else dirtyPort.markClean(tabId);
    documents.commitDocumentState(document);
    documents.commitCurrentPath(path);
    documents.commitDirty(dirty);
    main.hydrate({
      tabId,
      comments: document.comments,
      editorJson: options.editorJson,
      html: document.html,
      scrollState: options.scrollState,
    }, {
      onFallback(error) {
        debugLog?.("renderer:document:set-content-fallback", {
          path, message: error?.message || String(error),
        });
      },
      onApplied({ contentSource, startedAt: contentStart }) {
        mainPane.setCommentVisibility(hideComments);
        const finishedAt = scheduler.now();
        debugLog?.("renderer:document:applied", {
          path,
          contentSource,
          htmlChars: (document.html || "").length,
          setContentMs: Math.round(finishedAt - contentStart),
          totalMs: Math.round(finishedAt - startedAt),
        });
      },
    });
  };

  const applyRightDocument = (tabId, document, options = {}) => {
    if (!document) return;
    right.hydrate({
      tabId,
      comments: document.comments,
      html: document.html,
      editorJson: options.editorJson,
      scrollState: options.scrollState,
      selectionState: options.selectionState,
    });
  };

  const restoreRightTab = (tabId) => {
    const state = documents.read();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (tab) applyRightDocument(tabId, tabId === state.activeTabId ? state.document : tab.document, tab);
  };

  // A switch changes the tab synchronously and the editor on the next frame.
  // Do not read any old pane data (including cached JSON) during that gap.
  const livePane = (pane, hydrator, tabId, sourceDocument) => {
    if (!sourceDocument || !hydrator.hasContentFor(tabId)) return null;
    return {
      ...pane,
      serializeDocument: () => serializePaneDocument({
        inferTitle,
        letterTemplates: readTemplates(),
        liveUpdatedAt: revisionPort.readLiveUpdatedAt(tabId),
        normalizeDocument,
        pane,
        sourceDocument,
        stripDerivedHtml,
      }),
    };
  };

  const mainDocument = (state) => livePane(mainPane, main, state.activeTabId, state.document);
  const rightSource = (state, id) => id === state.activeTabId
    ? state.document
    : state.tabs.find((tab) => tab.id === id)?.document;
  const getSaveDocument = () => {
    const state = documents.read();
    return mainDocument(state)?.serializeDocument() || state.document;
  };
  const getRightSplitSaveDocument = () => {
    const { rightSplitTabId: id } = groups.read();
    const source = rightSource(documents.read(), id);
    return livePane(rightPane, right, id, source)?.serializeDocument() || source || null;
  };
  const snapshotLiveTabs = ({ includeEditorJson = false } = {}) => {
    const state = documents.read();
    const { rightSplitTabId: id } = groups.read();
    return captureDocumentWorkspaceSnapshot({
      activeDocument: state.document,
      activeTabId: state.activeTabId,
      currentDirty: state.dirty,
      currentPath: state.currentPath,
      estimateSerializedBytes,
      includeEditorJson,
      mainPane: mainDocument(state),
      rightPane: livePane(rightPane, right, id, rightSource(state, id)),
      rightTabId: id,
      revisionPort,
      runtimePort: {
        isDirty: dirtyPort.isDirty,
        readEditorSource: tabRuntimePort.readEditorSource,
      },
      tabs: state.tabs,
    });
  };

  // A picker may outlive its tab. The same TipTap instance is reused even
  // when another file has already been loaded into that pane.
  /**
   * @param {"main"|"right"} side
   * @param {string} tabId
   * @returns {() => boolean}
   */
  const captureEditTarget = (side, tabId) => {
    const secondary = side === "right";
    const hydrator = secondary ? right : main;
    const generation = hydrator.readGeneration();
    return () => generation === hydrator.readGeneration()
      && hydrator.hasContentFor(tabId)
      && tabId === (secondary ? groups.read().rightSplitTabId : documents.read().activeTabId);
  };

  const updateMetadata = (side, patch) => {
    const secondary = side === "right";
    const { activeTabId } = documents.read();
    const tabId = secondary ? groups.read().rightSplitTabId : activeTabId;
    if (!tabId) return;
    const updatedAt = new Date().toISOString();
    recordTabMutation(tabId, updatedAt);
    const update = (document) => ({ ...document, ...patch, updatedAt });
    if (secondary) {
      documents.commitOpenTabs((tabs) => tabs.map((tab) => (
        tab.id === tabId
          ? { ...tab, title: patch.title ?? tab.title, document: update(tab.document), dirty: true }
          : tab
      )));
    }
    if (tabId === activeTabId) documents.commitDocumentState(update);
  };

  return Object.freeze({
    applyDocument, applyRightDocument, restoreRightTab, onEditorUpdate, captureEditTarget,
    getSaveDocument, getRightSplitSaveDocument, snapshotLiveTabs, recordTabMutation, updateMetadata,
  });
}

export function createMetadataActions(session, side, readOnly) {
  return {
    onTitleChange(title) {
      if (!readOnly) session.updateMetadata(side, { title: String(title || "").slice(0, DOCUMENT_TITLE_MAX_CHARS) });
    },
    onAuthorChange(author) {
      if (!readOnly) session.updateMetadata(side, { author: author.slice(0, 40) });
    },
    onDateChange(displayDate) {
      if (!readOnly) session.updateMetadata(side, { displayDate: displayDate.slice(0, 40) });
    },
  };
}
