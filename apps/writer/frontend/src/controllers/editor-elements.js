import { useCallback, useEffect, useState } from "react";
import {
  PAPER_BOOKMARK_ACTIVATE_EVENT, PAPER_MATH_EDIT_REQUEST_EVENT,
  PAPER_MERMAID_EDIT_REQUEST_EVENT, applyMermaidDraft, insertBookmark,
  insertCodeBlock, insertMathDraft, removeBookmark, updateBookmark, updateMathDraftAt,
  updateMermaidDraftAt,
} from "../professional-content/index.js";
import { captureEmojiInsertionContext, insertEmojiFromContext } from "../emoji/index.js";

const CLOSED_PANEL = Object.freeze({
  kind: "", editor: null, tabId: "", documentId: "", revision: "",
  selection: null, initialValue: null, updatePosition: null,
});

export function useEditorElements({
  activeWorkEditor, activeWorkDocument, activeWorkTabId, activeWorkReadOnly,
  splitPaneActive, captureTarget,
}, {
  activeTabIdRef, documentStateRef, rightSplitTabIdRef, setActivePane,
  setLeftSidebarMode, setStructureMode, setLeftSidebarCollapsed, documentRevisionPort,
  rightSplitDocument, editor, rightSplitEditor, activeTabReadOnly, rightSplitReadOnly,
  showPromptDialog, showStatus,
}) {
  const [emojiPicker, setEmojiPicker] = useState({ open: false, context: null });
  const [professionalUi, setProfessionalUi] = useState(CLOSED_PANEL);
  const handleOpenEmojiPicker = useCallback(() => {
    const editorId = splitPaneActive ? "right" : "main";
    const context = captureEmojiInsertionContext({
      tabId: activeWorkTabId,
      documentId: activeWorkDocument?.documentId,
      editorId,
      editor: activeWorkEditor,
      revision: documentRevisionPort.readLiveRevision(activeWorkTabId),
    });
    if (!context) {
      showStatus("当前选区无法插入表情", "warning");
      return;
    }
    setEmojiPicker({ open: true, context });
  }, [
    activeWorkDocument?.documentId,
    activeWorkEditor,
    activeWorkTabId,
    documentRevisionPort,
    showStatus,
    splitPaneActive,
  ]);

  const handleSelectEmoji = useCallback((unicode) => {
    const editorId = splitPaneActive ? "right" : "main";
    return insertEmojiFromContext(emojiPicker.context, {
      tabId: activeWorkTabId,
      documentId: activeWorkDocument?.documentId,
      editorId,
      editor: activeWorkEditor,
      revision: documentRevisionPort.readLiveRevision(activeWorkTabId),
    }, unicode);
  }, [
    activeWorkDocument?.documentId,
    activeWorkEditor,
    activeWorkTabId,
    documentRevisionPort,
    emojiPicker.context,
    splitPaneActive,
  ]);

  const closeProfessionalUi = useCallback(() => setProfessionalUi(CLOSED_PANEL), []);

  const handleInsertCodeBlock = useCallback(() => {
    if (!activeWorkEditor || activeWorkReadOnly) {
      showStatus("当前信笺不可编辑", "warning");
      return false;
    }
    return insertCodeBlock(activeWorkEditor, {
      language: "plaintext",
      wrap: false,
    });
  }, [activeWorkEditor, activeWorkReadOnly, showStatus]);

  const handleInsertBookmark = useCallback(() => {
    if (!activeWorkEditor || activeWorkReadOnly) {
      showStatus("当前信笺不可编辑", "warning");
      return false;
    }
    const inserted = insertBookmark(activeWorkEditor);
    if (inserted) {
      setLeftSidebarCollapsed(false);
      setLeftSidebarMode("structure");
      setStructureMode("bookmarks");
    }
    return inserted;
  }, [activeWorkEditor, activeWorkReadOnly, showStatus]);

  const openProfessionalUi = useCallback((kind, initialValue = null) => {
    if (!activeWorkEditor || activeWorkReadOnly) {
      showStatus("当前信笺不可编辑", "warning");
      return;
    }
    const { from, to } = activeWorkEditor.state.selection;
    setProfessionalUi({
      kind,
      editor: activeWorkEditor,
      tabId: activeWorkTabId,
      documentId: String(activeWorkDocument?.documentId || ""),
      revision: documentRevisionPort.readLiveRevision(activeWorkTabId),
      selection: { from, to },
      initialValue,
      updatePosition: null,
    });
  }, [
    activeWorkDocument?.documentId,
    activeWorkEditor,
    activeWorkReadOnly,
    activeWorkTabId,
    documentRevisionPort,
    showStatus,
  ]);

  const resolveProfessionalTarget = useCallback((restoreSelection) => {
    const stale = (
      !professionalUi.kind
      || !professionalUi.editor
      || professionalUi.editor !== activeWorkEditor
      || professionalUi.tabId !== activeWorkTabId
      || professionalUi.documentId !== String(activeWorkDocument?.documentId || "")
      || professionalUi.revision !== documentRevisionPort.readLiveRevision(activeWorkTabId)
      || activeWorkReadOnly
    );
    if (stale) {
      closeProfessionalUi();
      showStatus("信笺或选区已变化，请重新打开元素面板", "warning");
      return null;
    }
    if (!restoreSelection) return professionalUi.editor;
    const maximum = professionalUi.editor.state.doc.content.size;
    const from = Math.max(0, Math.min(maximum, Number(professionalUi.selection?.from) || 0));
    const to = Math.max(from, Math.min(maximum, Number(professionalUi.selection?.to) || from));
    const restored = professionalUi.editor
      .chain()
      .focus()
      .setTextSelection({ from, to })
      .run();
    return restored ? professionalUi.editor : null;
  }, [
    activeWorkDocument?.documentId,
    activeWorkEditor,
    activeWorkReadOnly,
    activeWorkTabId,
    closeProfessionalUi,
    documentRevisionPort,
    professionalUi,
    showStatus,
  ]);

  const applyDraft = useCallback((draft, operation, insert, update) => {
    const editing = operation?.update && Number.isFinite(Number(operation.position));
    const target = resolveProfessionalTarget(!editing);
    if (!target) return false;
    return editing ? update(target, Number(operation.position), draft) : insert(target, draft);
  }, [resolveProfessionalTarget]);

  const handleInsertMathDraft = useCallback((draft, operation) => (
    applyDraft(draft, operation, insertMathDraft, updateMathDraftAt)
  ), [applyDraft]);
  const handleInsertMermaidDraft = useCallback((draft, operation) => (
    applyDraft(draft, operation, applyMermaidDraft, updateMermaidDraftAt)
  ), [applyDraft]);

  useEffect(() => {
    if (!professionalUi.kind) return;
    if (
      professionalUi.editor !== activeWorkEditor
      || professionalUi.tabId !== activeWorkTabId
      || professionalUi.documentId !== String(activeWorkDocument?.documentId || "")
      || activeWorkReadOnly
    ) {
      closeProfessionalUi();
    }
  }, [
    activeWorkDocument?.documentId,
    activeWorkEditor,
    activeWorkReadOnly,
    activeWorkTabId,
    closeProfessionalUi,
    professionalUi.documentId,
    professionalUi.editor,
    professionalUi.kind,
    professionalUi.tabId,
  ]);

  useEffect(() => {
    const openDraft = (kind, event) => {
      const detail = event?.detail || {};
      const targetEditor = detail.editor;
      const position = Number(detail.position);
      if (!targetEditor || !Number.isFinite(position)) return;

      const inMain = targetEditor === editor;
      const inRight = targetEditor === rightSplitEditor;
      if (!inMain && !inRight) return;
      const tabId = inRight ? rightSplitTabIdRef.current : activeTabIdRef.current;
      const targetDocument = inRight ? rightSplitDocument : documentStateRef.current;
      const readOnly = inRight ? rightSplitReadOnly : activeTabReadOnly;
      if (!tabId || readOnly) {
        showStatus("当前信笺不可编辑", "warning");
        return;
      }
      const node = targetEditor.state.doc.nodeAt(position);
      if (kind === "mermaid" && node?.type?.name !== "paperMermaid") return;
      setActivePane(inRight ? "right" : "main");
      setProfessionalUi({
        kind,
        editor: targetEditor,
        tabId,
        documentId: String(targetDocument?.documentId || ""),
        revision: documentRevisionPort.readLiveRevision(tabId),
        selection: {
          from: position,
          to: Math.min(targetEditor.state.doc.content.size, position + (node?.nodeSize || 1)),
        },
        initialValue: detail.initialValue || null,
        updatePosition: position,
      });
    };
    const editMath = (event) => openDraft("math", event);
    const editMermaid = (event) => openDraft("mermaid", event);
    window.addEventListener(PAPER_MATH_EDIT_REQUEST_EVENT, editMath);
    window.addEventListener(PAPER_MERMAID_EDIT_REQUEST_EVENT, editMermaid);
    return () => {
      window.removeEventListener(PAPER_MATH_EDIT_REQUEST_EVENT, editMath);
      window.removeEventListener(PAPER_MERMAID_EDIT_REQUEST_EVENT, editMermaid);
    };
  }, [
    activeTabIdRef,
    activeTabReadOnly,
    documentStateRef,
    rightSplitTabIdRef,
    documentRevisionPort,
    editor,
    rightSplitDocument,
    rightSplitEditor,
    rightSplitReadOnly,
    setActivePane,
    showStatus,
  ]);

  useEffect(() => {
    const handleBookmarkActivate = (event) => {
      const editorDom = event?.detail?.editorDom;
      if (!editorDom) return;
      if (editorDom === rightSplitEditor?.view?.dom) setActivePane("right");
      else if (editorDom === editor?.view?.dom) setActivePane("main");
      else return;
      setLeftSidebarCollapsed(false);
      setLeftSidebarMode("structure");
      setStructureMode("bookmarks");
    };
    window.addEventListener(PAPER_BOOKMARK_ACTIVATE_EVENT, handleBookmarkActivate);
    return () => window.removeEventListener(PAPER_BOOKMARK_ACTIVATE_EVENT, handleBookmarkActivate);
  }, [editor, rightSplitEditor, setActivePane]);

  const handleJumpBookmark = useCallback((bookmark) => {
    const targetEditor = activeWorkEditor;
    const maximum = targetEditor?.state?.doc?.content?.size || 0;
    const position = Math.max(0, Math.min(maximum, Number(bookmark?.position) + 1 || 0));
    if (!targetEditor || !targetEditor.chain().focus().setTextSelection(position).run()) return;
    window.requestAnimationFrame(() => {
      try {
        const target = targetEditor.view.domAtPos(position).node;
        const element = target.nodeType === (window.Node?.ELEMENT_NODE ?? 1)
          ? target
          : target.parentElement;
        element?.scrollIntoView?.({ block: "center", inline: "nearest" });
      } catch {
        // The document may have switched while the frame was pending.
      }
    });
  }, [activeWorkEditor]);

  const handleRemoveBookmark = useCallback((bookmark) => {
    if (!activeWorkEditor || activeWorkReadOnly) return false;
    return removeBookmark(activeWorkEditor, bookmark?.bookmarkId);
  }, [activeWorkEditor, activeWorkReadOnly]);

  const handleRenameBookmark = useCallback(async (bookmark) => {
    if (!activeWorkEditor || activeWorkReadOnly || !bookmark?.bookmarkId) return false;
    const stillCurrent = captureTarget();
    const nextLabel = await showPromptDialog({
      eyebrow: "正文书签",
      title: "编辑书签名称",
      message: "留空会恢复为正文摘要名称。",
      label: "书签名称",
      defaultValue: bookmark.label || "",
      placeholder: bookmark.context || "例如：关键结论",
      confirmLabel: "保存",
      maxLength: 200,
    });
    if (nextLabel === null || !stillCurrent()) return false;
    const normalizedLabel = String(nextLabel).trim();
    const updated = updateBookmark(activeWorkEditor, bookmark.bookmarkId, {
      label: normalizedLabel,
    });
    if (updated) {
      showStatus(normalizedLabel ? "书签名称已更新" : "书签名称已清除", "success");
    }
    return updated;
  }, [activeWorkEditor, activeWorkReadOnly, captureTarget, showPromptDialog, showStatus]);

  const draftProps = {
    editor: professionalUi.editor,
    initialValue: professionalUi.initialValue,
    update: professionalUi.updatePosition !== null && Number.isFinite(Number(professionalUi.updatePosition)),
    updatePosition: professionalUi.updatePosition,
    onClose: closeProfessionalUi,
  };
  return {
    handleOpenEmojiPicker, handleInsertCodeBlock, handleInsertBookmark, openProfessionalUi,
    handleJumpBookmark, handleRemoveBookmark, handleRenameBookmark,
    elementPanelOpen: emojiPicker.open || Boolean(professionalUi.kind),
    emojiProps: {
      open: emojiPicker.open,
      onSelect: handleSelectEmoji,
      onRequestClose: () => setEmojiPicker({ open: false, context: null }),
      editorFocusRef: { current: emojiPicker.context?.editor?.view?.dom || null },
    },
    mathProps: { ...draftProps, open: professionalUi.kind === "math", onSubmit: handleInsertMathDraft },
    mermaidProps: { ...draftProps, open: professionalUi.kind === "mermaid", onSubmit: handleInsertMermaidDraft },
  };
}
