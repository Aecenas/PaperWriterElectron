import { useMemo } from "react";
import { bridge } from "../bridge.js";
import { createDocumentId } from "../document-schema-v2.js";
import {
  AUDIO_MAX_BYTES, VIDEO_MAX_BYTES, normalizeImageText, normalizeMediaFileName,
  normalizeMediaMime,
} from "../content-limits.js";
import { normalizeImageSource, normalizeMediaSource } from "../resource-safety.js";

export function createEditorMediaActions({
  activeWorkEditor, activeWorkReadOnly, captureTarget, showStatus, pickerBridge = bridge,
}) {
  const handleInsertImage = async () => {
    if (activeWorkReadOnly || !activeWorkEditor) {
      showStatus("当前信笺为只读，不能插入图片", "warning");
      return;
    }
    const stillCurrent = captureTarget();
    if (!stillCurrent()) return;
    let result;
    try {
      result = await pickerBridge.pickImage();
    } catch (error) {
      showStatus(error?.message || "图片暂存失败，未插入文档", "warning");
      return;
    }
    if (!stillCurrent() || result?.canceled) {
      return;
    }
    if (result?.error === "unsupported-type") {
      showStatus("不支持这种图片格式，请选择 PNG、JPEG、GIF、WebP 或 BMP", "warning");
      return;
    }
    const src = normalizeImageSource(result?.src || result?.dataUrl);
    if (!src) {
      showStatus("图片资源地址无效，未插入文档", "warning");
      return;
    }
    activeWorkEditor.chain().focus().setImage({
      src,
      alt: normalizeImageText(result.name || "图片"),
      caption: "",
      width: "78%",
      imageId: createDocumentId(),
    }).run();
  };

  const handleInsertMedia = async (kind) => {
    if (activeWorkReadOnly || !activeWorkEditor) {
      showStatus("当前信笺为只读，不能插入媒体", "warning");
      return;
    }
    const picker = kind === "video" ? pickerBridge.pickVideo : pickerBridge.pickAudio;
    const stillCurrent = captureTarget();
    if (!stillCurrent()) return;
    let result;
    try {
      result = await picker?.();
    } catch {
      showStatus(`${kind === "video" ? "视频" : "音频"}文件读取失败`, "warning");
      return;
    }
    if (!stillCurrent() || !result || result.canceled) {
      return;
    }
    const label = kind === "video" ? "视频" : "音频";
    const maxBytes = kind === "video" ? VIDEO_MAX_BYTES : AUDIO_MAX_BYTES;
    if (result.error === "too-large") {
      showStatus(`${label}文件不能超过 ${Math.round(maxBytes / 1024 / 1024)} MB`, "warning");
      return;
    }
    if (result.error === "unsupported-type") {
      showStatus(`不支持这个${label}格式`, "warning");
      return;
    }
    const mediaSource = normalizeMediaSource(result.src || result.dataUrl, kind);
    if (result.error || !mediaSource) {
      showStatus(`${label}文件读取失败`, "warning");
      return;
    }
    activeWorkEditor.chain().focus().insertContent({
      type: "paperMedia",
      attrs: {
        kind,
        src: mediaSource,
        fileName: normalizeMediaFileName(result.fileName || result.name, `未命名${label}`),
        mime: normalizeMediaMime(result.mime, kind),
        width: "78%",
      },
    }).run();
    showStatus(`${label}已插入`, "success");
  };

  return { handleInsertImage, handleInsertMedia };
}

export function useEditorMediaActions({ activeWorkEditor, activeWorkReadOnly, captureTarget }, showStatus) {
  return useMemo(() => createEditorMediaActions({
    activeWorkEditor, activeWorkReadOnly, captureTarget, showStatus,
  }), [activeWorkEditor, activeWorkReadOnly, captureTarget, showStatus]);
}
