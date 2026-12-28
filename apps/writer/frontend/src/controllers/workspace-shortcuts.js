import { useEffect, useCallback } from "react";
import { WORKSPACE_GROUP_ID, WORKSPACE_VIEW_KIND, getActiveWorkspaceView } from "../workspace-groups.js";
import { isGlobalShortcutBlocked } from "../ui-interactions.js";
import { bridge } from "../bridge.js";

// Keep document commands ahead of Escape's pane and fullscreen fallbacks.
// Both listeners respect a command already consumed by a dialog or search.
export function bindWorkspaceShortcuts(host, {
  activePane, workspaceGroupsRef, searchMode, openSearch, closeSearch,
  handleCloseGroupView, handleNew, handleOpen, handleImportDocument, handleSave,
  handleOpenExportDialog,
}) {
  const handleKeyDown = (event) => {
    if (isGlobalShortcutBlocked(event, host.document)) return;
    if (event.key === "Escape" && searchMode) {
      event.preventDefault();
      closeSearch();
      return;
    }
    if (!(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    const state = workspaceGroupsRef.current;
    const focusedGroupId = activePane === "right" && state.secondary.views.length
      ? WORKSPACE_GROUP_ID.SECONDARY
      : WORKSPACE_GROUP_ID.PRIMARY;
    const focusedView = getActiveWorkspaceView(state, focusedGroupId);
    const focusedResearch = focusedGroupId === WORKSPACE_GROUP_ID.SECONDARY
      && focusedView?.kind === WORKSPACE_VIEW_KIND.RESEARCH;
    if (!event.altKey && key === "w") {
      if (host.document.querySelector("[role='dialog'],[role='alertdialog']")) return;
      event.preventDefault();
      if (focusedView) void handleCloseGroupView(focusedGroupId, focusedView.viewId);
      return;
    }
    if (event.altKey && key === "i") {
      event.preventDefault();
      handleImportDocument();
    } else if (event.altKey && key === "e") {
      event.preventDefault();
      handleOpenExportDialog();
    } else if (!event.altKey && key === "n") {
      event.preventDefault();
      handleNew();
    } else if (!event.altKey && key === "o") {
      event.preventDefault();
      handleOpen();
    } else if (key === "s") {
      event.preventDefault();
      handleSave(event.shiftKey);
    } else if (key === "f") {
      event.preventDefault();
      if (focusedResearch) {
        closeSearch();
        host.dispatchEvent(new host.CustomEvent("paper-pdf-find"));
      } else openSearch("document");
    } else if (key === "h") {
      event.preventDefault();
      if (!focusedResearch) openSearch("document", { replace: true });
    } else if (key === "p") {
      event.preventDefault();
      openSearch("workspace");
    }
  };

  host.document.addEventListener("keydown", handleKeyDown, true);
  return () => host.document.removeEventListener("keydown", handleKeyDown, true);
}

export function useWorkspaceShortcuts({
  activePane, workspaceGroupsRef, searchMode, openSearch, closeSearch,
  handleCloseGroupView, handleNew, handleOpen, handleImportDocument, handleSave,
  handleOpenExportDialog,
}) {
  useEffect(() => bindWorkspaceShortcuts(window, {
    activePane, workspaceGroupsRef, searchMode, openSearch, closeSearch,
    handleCloseGroupView, handleNew, handleOpen, handleImportDocument, handleSave,
    handleOpenExportDialog,
  }), [
    activePane, workspaceGroupsRef, searchMode, openSearch, closeSearch,
    handleCloseGroupView, handleNew, handleOpen, handleImportDocument, handleSave,
    handleOpenExportDialog,
  ]);
}

export function bindImmersiveShortcuts(host, {
  activePane, workspaceGroupsRef, internalLinkPicker, setInternalLinkPicker,
  immersiveMode, aiMode, handleCloseGroupView, requestExitAiMode, setImmersive,
}) {
  const handleKeyDown = (event) => {
    if (isGlobalShortcutBlocked(event, host.document)) return;
    if (event.key === "F11") {
      event.preventDefault();
      setImmersive(!immersiveMode);
      return;
    }
    if (event.key !== "Escape") return;
    if (event.target?.closest?.("input, textarea, select, [contenteditable='true']")) return;
    if (host.document.querySelector("[role='dialog'],[role='alertdialog'],.nav-menu-popover,.tree-context-menu,.template-select-popover")) return;
    if (internalLinkPicker) {
      event.preventDefault();
      setInternalLinkPicker(null);
      return;
    }
    const activeSecondary = getActiveWorkspaceView(workspaceGroupsRef.current, WORKSPACE_GROUP_ID.SECONDARY);
    if (activePane === "right" && activeSecondary?.kind === WORKSPACE_VIEW_KIND.RESEARCH) {
      event.preventDefault();
      void handleCloseGroupView(WORKSPACE_GROUP_ID.SECONDARY, activeSecondary.viewId);
      return;
    }
    if (!immersiveMode) return;
    if (aiMode) {
      event.preventDefault();
      void requestExitAiMode();
      return;
    }
    event.preventDefault();
    setImmersive(false);
  };
  host.document.addEventListener("keydown", handleKeyDown, true);
  return () => host.document.removeEventListener("keydown", handleKeyDown, true);
}

export function useImmersiveLifecycle({
  activePane, workspaceGroupsRef, internalLinkPicker, setInternalLinkPicker,
  immersiveMode, setImmersiveMode, aiMode, handleCloseGroupView, aiLayoutPort,
  requestExitAiMode,
}) {
  useEffect(() => {
    aiLayoutPort.transitionImmersiveLayout({
      activePane,
      aiMode,
      immersiveMode,
    });
  }, [activePane, aiLayoutPort, aiMode, immersiveMode]);

  const setImmersive = useCallback(async (nextValue) => {
    const next = Boolean(nextValue);
    await bridge.setFullscreen?.(next);
    setImmersiveMode(next);
  }, [setImmersiveMode]);

  useEffect(() => bridge.onFullscreenChanged?.((payload) => {
    setImmersiveMode(Boolean(payload?.fullscreen));
  }), [setImmersiveMode]);

  useEffect(() => bindImmersiveShortcuts(window, {
    activePane, workspaceGroupsRef, internalLinkPicker, setInternalLinkPicker,
    immersiveMode, aiMode, handleCloseGroupView, requestExitAiMode, setImmersive,
  }), [
    activePane, workspaceGroupsRef, internalLinkPicker, setInternalLinkPicker,
    immersiveMode, aiMode, handleCloseGroupView, requestExitAiMode, setImmersive,
  ]);
  return setImmersive;
}
