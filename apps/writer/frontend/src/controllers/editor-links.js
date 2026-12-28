import { useCallback, useState } from "react";
import { getEditorLinkContext } from "../editor/index.js";

export function useEditorLinkActions({
  activeWorkEditor, activeWorkReadOnly, activeWorkSelectionRef,
}, showStatus) {
  const [linkDialog, setLinkDialog] = useState(null);
  const handleOpenLinkDialog = useCallback(() => {
    if (activeWorkReadOnly) {
      showStatus("当前信笺为只读，不能修改链接", "warning");
      return;
    }
    const context = getEditorLinkContext(activeWorkEditor, activeWorkSelectionRef);
    if (!context || !activeWorkEditor) {
      return;
    }
    setLinkDialog({ ...context, editor: activeWorkEditor });
  }, [activeWorkEditor, activeWorkReadOnly, activeWorkSelectionRef, showStatus]);

  const handleCloseLinkDialog = useCallback(() => {
    setLinkDialog(null);
  }, []);

  const handleEditLinkFromCanvas = useCallback((context, targetEditor) => {
    if (!context?.editing || !targetEditor) {
      return;
    }
    setLinkDialog({ ...context, editor: targetEditor });
  }, []);

  const handleSubmitLink = useCallback(({ text, url }) => {
    if (!linkDialog?.editor || activeWorkReadOnly) {
      if (activeWorkReadOnly) showStatus("当前信笺为只读，不能修改链接", "warning");
      return;
    }
    const content = {
      type: "paperExternalLink",
      attrs: { href: url, label: text },
    };
    linkDialog.editor
      .chain()
      .focus()
      .insertContentAt({ from: linkDialog.from, to: linkDialog.to }, content)
      .setTextSelection(linkDialog.from + 1)
      .run();
    setLinkDialog(null);
    showStatus(linkDialog.editing ? "链接已更新" : "链接已插入", "success");
  }, [activeWorkReadOnly, linkDialog, showStatus]);

  const handleRemoveLink = useCallback(() => {
    if (!linkDialog?.editor || activeWorkReadOnly) {
      if (activeWorkReadOnly) showStatus("当前信笺为只读，不能修改链接", "warning");
      return;
    }
    const label = String(linkDialog.text || "");
    linkDialog.editor.chain().focus().insertContentAt(
      { from: linkDialog.from, to: linkDialog.to },
      label ? { type: "text", text: label } : "",
    ).setTextSelection(linkDialog.from + label.length).run();
    setLinkDialog(null);
    showStatus("链接已移除", "success");
  }, [activeWorkReadOnly, linkDialog, showStatus]);

  return {
    handleOpenLinkDialog,
    handleEditLinkFromCanvas,
    linkDialogProps: {
      dialog: linkDialog,
      onClose: handleCloseLinkDialog,
      onSubmit: handleSubmitLink,
      onRemove: handleRemoveLink,
    },
  };
}
