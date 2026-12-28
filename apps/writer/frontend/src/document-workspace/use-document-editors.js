import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useEditor } from "@tiptap/react";
import {
  createPaperEditorExtensions,
  getDocumentComments,
  setDocumentCommentVisibility,
  syncDocumentCommentDecorations,
} from "../editor/index.js";
import {
  readEditorSelectionState,
  replaceEditorContentWithoutHistory,
  restoreEditorSelectionWithoutHistory,
} from "../editor-lifecycle.js";
import { stripDerivedKnowledgeDataFromHtml } from "../knowledge-extensions.js";
import { readCanvasScrollState, restoreCanvasScrollState } from "./canvas-state.js";
import { createPaneReaders } from "./editor-runtime.js";
import { createDocumentEditorSession } from "./editor-session.js";

const frameScheduler = {
  requestFrame: (callback) => window.requestAnimationFrame(callback),
  defer: (callback) => window.setTimeout(callback, 0),
  now: () => window.performance?.now?.() || Date.now(),
};

function bindPane(editor, canvas, savedSelection) {
  const pane = {
    ...createPaneReaders(editor),
    readComments: (fallback) => getDocumentComments(editor.current, fallback),
    readScrollState: () => readCanvasScrollState(canvas.current),
    restoreScrollState: (state) => restoreCanvasScrollState(canvas.current, state),
    replaceContentWithoutHistory: (content) => replaceEditorContentWithoutHistory(editor.current, content),
    syncComments: (comments) => syncDocumentCommentDecorations(editor.current, comments),
    setCommentVisibility: (hidden) => setDocumentCommentVisibility(editor.current, hidden),
  };
  // Only the secondary editor restores the selection stored with its tab.
  if (savedSelection) {
    pane.readSelectionState = () => readEditorSelectionState(editor.current);
    pane.restoreSelectionWithoutHistory = (state) => restoreEditorSelectionWithoutHistory(editor.current, state);
    pane.captureSelectionState = () => { savedSelection.current = pane.readSelectionState(); };
  }
  return pane;
}

function usePaneEditor({ side, session, editorRef, selectionRef, initialHtml, setActivePane }) {
  const [options] = useState(() => ({
    shouldRerenderOnTransaction: false,
    extensions: createPaperEditorExtensions(),
    content: initialHtml,
    editorProps: { attributes: { class: "paper-editor", spellcheck: "true" } },
    onSelectionUpdate: ({ editor }) => {
      selectionRef.current = readEditorSelectionState(editor);
    },
    onFocus: () => setActivePane(side),
    onUpdate: ({ transaction }) => session.onEditorUpdate(side, transaction),
  }));
  const editor = useEditor(options);
  editorRef.current = editor;
  return editor;
}

/** Invalidate open pickers and prompts on a pane, access or document change. */
export function useEditTarget({
  editorSession, activeWorkEditor, activeWorkReadOnly, activeWorkTabId,
  activeWorkDocument, activeWorkSelectionRef, splitPaneActive,
}) {
  const generation = useRef(0);
  const documentId = activeWorkDocument?.documentId;
  const side = splitPaneActive ? "right" : "main";
  useLayoutEffect(() => () => {
    generation.current += 1;
  }, [activeWorkEditor, activeWorkReadOnly, activeWorkTabId, documentId, side]);

  const captureTarget = useCallback(() => {
    const version = generation.current;
    const hasContent = editorSession.captureEditTarget(side, activeWorkTabId);
    return () => version === generation.current && !activeWorkReadOnly
      && Boolean(activeWorkEditor) && !activeWorkEditor.isDestroyed
      && activeWorkEditor.isEditable !== false && hasContent();
  }, [activeWorkEditor, activeWorkReadOnly, activeWorkTabId, editorSession, side]);

  return {
    activeWorkEditor, activeWorkReadOnly, activeWorkTabId, activeWorkDocument,
    activeWorkSelectionRef, splitPaneActive, captureTarget,
  };
}

export function useDocumentEditors({
  documentStorePort,
  groupStorePort,
  runtime,
  mainCanvasRef,
  rightCanvasRef,
  letterTemplates,
  setActivePane,
  debugLog,
}) {
  const mainEditorRef = useRef(null);
  const rightSplitEditorRuntimeRef = useRef(null);
  const editorSelectionRef = useRef(null);
  const rightSplitSelectionRef = useRef(null);
  const templates = useRef(letterTemplates);
  templates.current = letterTemplates;

  // Re-rendering, changing templates or toggling AI must not reset a pending frame.
  const [session] = useState(() => createDocumentEditorSession({
    documentStorePort, groupStorePort, runtime, debugLog,
    scheduler: frameScheduler,
    readTemplates: () => templates.current,
    stripDerivedHtml: stripDerivedKnowledgeDataFromHtml,
    mainPane: bindPane(mainEditorRef, mainCanvasRef),
    rightPane: bindPane(rightSplitEditorRuntimeRef, rightCanvasRef, rightSplitSelectionRef),
  }));
  const editor = usePaneEditor({
    side: "main", session, setActivePane,
    editorRef: mainEditorRef,
    selectionRef: editorSelectionRef,
    initialHtml: documentStorePort.read().document.html,
  });
  const rightSplitEditor = usePaneEditor({
    side: "right", session, setActivePane,
    editorRef: rightSplitEditorRuntimeRef,
    selectionRef: rightSplitSelectionRef,
    initialHtml: "<p></p>",
  });
  return { session, editor, rightSplitEditor, editorSelectionRef, rightSplitSelectionRef, rightSplitEditorRuntimeRef };
}
