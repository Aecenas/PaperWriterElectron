import { useCallback, useState, useRef } from "react";
import { bridge } from "../bridge.js";
import { prepareDocumentHistoryOperation } from "../history/index.js";
import { normalizeDocument } from "../document-workspace/model.js";
import { positionDocumentContextMenu } from "../DocumentContextMenu.jsx";
import { WORKSPACE_GROUP_ID, WORKSPACE_VIEW_KIND, getActiveWorkspaceView } from "../workspace-groups.js";
import { PAGE_VIEW_MODES } from "../pagination/index.js";

export function useDocumentHistory({
  letterTemplates, activeTabId, activeTabIdRef, documentStorePort, openTabs,
  openTabsRef, rightSplitTabId, rightSplitTabIdRef, documentDirtyPort,
  documentRevisionPort, editorSession, getSaveDocument, getRightSplitSaveDocument,
  activeWorkTabId, showConfirmDialog, showStatus, applyDocument,
  documentPersistenceController,
}) {
  const [historyDialog, setHistoryDialog] = useState({ open: false, tabId: "" });
  const historyReturnFocusRef = useRef(null);
  const handleOpenDocumentHistory = useCallback((
    tabId = activeWorkTabId,
    returnFocusElement = null,
  ) => {
    if (!tabId) return;
    historyReturnFocusRef.current = returnFocusElement
      || window.document.activeElement
      || null;
    setHistoryDialog({
      open: true,
      tabId,
    });
  }, [activeWorkTabId]);

  const handlePrepareDocumentHistoryOperation = useCallback(
    () => prepareDocumentHistoryOperation({
      tabId: historyDialog.tabId,
      persistenceController: documentPersistenceController,
      documentStorePort,
      dirtyPort: documentDirtyPort,
      revisionPort: documentRevisionPort,
      getDocumentRevision: (path) => bridge.getDocumentRevision?.(path),
    }),
    [
      documentDirtyPort,
      documentPersistenceController,
      documentRevisionPort,
      documentStorePort,
      historyDialog.tabId,
    ],
  );

  const handleHistoryRestored = useCallback(async () => {
    const targetTabId = historyDialog.tabId;
    const targetTab = openTabsRef.current.find((tab) => tab.id === targetTabId);
    if (!targetTab?.path) return;
    const revision = documentRevisionPort.readLiveRevision(targetTabId);
    const loaded = await bridge.openDocumentPath(targetTab.path);
    if (!loaded?.document) throw new Error("恢复已写入磁盘，但重新载入失败");
    const currentTab = openTabsRef.current.find((tab) => tab.id === targetTabId);
    if (!currentTab) return;
    if (currentTab.path !== targetTab.path
      || documentRevisionPort.readLiveRevision(targetTabId) !== revision) {
      throw new Error("恢复已写入磁盘，本地信笺已变化，未覆盖当前编辑");
    }
    const normalized = normalizeDocument(loaded.document, letterTemplates);
    const nextTabs = openTabsRef.current.map((tab) => (
      tab.id === targetTabId
        ? {
          ...tab,
          document: normalized,
          editorJson: null,
          editorJsonBytes: 0,
          dirty: false,
          externalChanged: false,
          diskRevision: loaded.diskRevision || tab.diskRevision,
          recoveryRevision: null,
        }
        : tab
    ));
    documentStorePort.commitOpenTabs(nextTabs);
    documentRevisionPort.commitDiskRevision(
      targetTabId,
      loaded.diskRevision || targetTab.diskRevision || null,
    );
    documentDirtyPort.markClean(targetTabId);
    if (targetTabId === activeTabIdRef.current) {
      applyDocument(normalized, targetTab.path, false);
    } else if (targetTabId === rightSplitTabIdRef.current) {
      editorSession.applyRightDocument(targetTabId, normalized);
    }
    setHistoryDialog({ open: false, tabId: "" });
    showStatus("已恢复所选版本；恢复前安全版本已固定保留", "success");
  }, [
    applyDocument,
    documentDirtyPort,
    documentRevisionPort,
    documentStorePort,
    historyDialog.tabId,
    letterTemplates,
    editorSession,
    activeTabIdRef,
    rightSplitTabIdRef,
    openTabsRef,
    showStatus,
  ]);

  const historyTargetTab = historyDialog.open
    ? openTabs.find((tab) => tab.id === historyDialog.tabId) || null
    : null;
  const historyTargetDocument = historyTargetTab?.id === activeTabId
    ? getSaveDocument()
    : (historyTargetTab?.id === rightSplitTabId
      ? getRightSplitSaveDocument()
      : historyTargetTab?.document);
  const historyTargetRevision = historyTargetTab
    ? (documentRevisionPort.readDiskRevision(historyTargetTab.id)
      || historyTargetTab.diskRevision
      || null)
    : null;
  return {
    handleOpenDocumentHistory,
    historyOpen: historyDialog.open,
    historyProps: {
      open: Boolean(historyDialog.open && historyTargetDocument),
      bridge,
      document: historyTargetDocument,
      filePath: historyTargetTab?.path || "",
      diskRevision: historyTargetRevision,
      returnFocusRef: historyReturnFocusRef,
      onClose: () => setHistoryDialog({ open: false, tabId: "" }),
      onPrepareOperation: handlePrepareDocumentHistoryOperation,
      onRestored: handleHistoryRestored,
      showConfirmDialog,
      onError: (error) => showStatus(`版本历史操作失败：${error?.message || error}`, "warning"),
    },
  };
}

// Menu commands always use the view that opened the menu, even if focus moved.
export function useDocumentMenu({
  openTabs, openTabsRef, setActivePane, workspaceGroups, workspaceGroupsRef, aiMode,
  mainCanvasRef, rightCanvasRef, editor, rightSplitEditor, getPageViewStateForTab,
  handleOpenGroupTabTemplate, handleMoveGroupDocument, handleCloseGroupView,
  handleSetDocumentPageViewMode, handleSetDocumentDisplaySize,
  handleOpenDocumentHistory, documentContextMenu, setDocumentContextMenu,
}) {
  const handleOpenCanvasDocumentContext = useCallback((event, pane) => {
    if (!event) return;
    if (aiMode) {
      event.preventDefault?.();
      event.stopPropagation?.();
      return;
    }
    const groupId = pane === "right"
      ? WORKSPACE_GROUP_ID.SECONDARY
      : WORKSPACE_GROUP_ID.PRIMARY;
    const view = getActiveWorkspaceView(workspaceGroupsRef.current, groupId);
    if (!view || view.kind !== WORKSPACE_VIEW_KIND.DOCUMENT) return;
    event.preventDefault();
    event.stopPropagation();
    setActivePane(pane === "right" ? "right" : "main");
    const tab = openTabsRef.current.find((candidate) => candidate.id === view.tabId);
    setDocumentContextMenu(positionDocumentContextMenu(event, {
      groupId,
      viewId: view.viewId,
      tabId: view.tabId,
      title: tab?.title || "当前信笺",
    }));
  }, [aiMode, openTabsRef, setActivePane, setDocumentContextMenu, workspaceGroupsRef]);

  const groupId = documentContextMenu?.groupId;
  const tab = openTabs.find((entry) => entry.id === documentContextMenu?.tabId);
  const view = workspaceGroups[groupId]?.views?.find((entry) => entry.viewId === documentContextMenu?.viewId);
  const secondary = groupId === WORKSPACE_GROUP_ID.SECONDARY;
  const target = { ...view, tabId: tab?.id };
  const pageViewState = tab ? getPageViewStateForTab(tab.id) : undefined;
  const moveTarget = secondary ? WORKSPACE_GROUP_ID.PRIMARY : WORKSPACE_GROUP_ID.SECONDARY;
  const moveAllowed = secondary || (
    workspaceGroups.primary.views.length > 1 && pageViewState?.mode !== PAGE_VIEW_MODES.SPREAD
  );

  return {
    handleOpenCanvasDocumentContext,
    documentMenuProps: {
      menu: !aiMode && tab && view ? documentContextMenu : null,
      title: tab?.title || "当前信笺",
      pageViewState,
      pageViewMode: pageViewState?.mode ?? PAGE_VIEW_MODES.CONTINUOUS,
      moveTarget,
      moveAllowed,
      onSetPageViewMode: (mode) => handleSetDocumentPageViewMode(target, mode, groupId),
      onSetDisplaySize: (size) => handleSetDocumentDisplaySize(target, size),
      onOpenHistory: () => handleOpenDocumentHistory(
        tab?.id, (secondary ? rightSplitEditor : editor)?.view?.dom,
      ),
      onOpenTemplate: () => handleOpenGroupTabTemplate(
        target, (secondary ? rightCanvasRef : mainCanvasRef).current,
      ),
      onMove: () => handleMoveGroupDocument(view?.viewId, moveTarget, null),
      onCloseDocument: () => handleCloseGroupView(groupId, view?.viewId),
      onDismiss: () => setDocumentContextMenu(null),
    },
  };
}
