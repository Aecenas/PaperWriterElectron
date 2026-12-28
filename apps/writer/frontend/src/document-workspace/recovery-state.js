import { recoveryTabId } from "./model.js";
import { normalizeSessionDiskRevision } from "./revisions.js";

export const EMPTY_RECOVERY = Object.freeze({
  recoveryPath: "",
  recoveryId: "",
  recoverySourcePath: "",
  recoveryBaseRevision: null,
  recoveryRevision: null,
  recoveredTemporary: false,
});

// The disk write and a subsequent recovery write capture different revisions.
// If recovery failed, the old file still belongs to its original path and base.
export function recoveryAfterManualSave(tab, { unchanged, result, recoveryWrite, recoveryRevision }) {
  if (unchanged) return EMPTY_RECOVERY;
  if (recoveryWrite?.path) {
    return {
      recoveryPath: recoveryWrite.path,
      recoveryId: recoveryWrite.recoveryId || recoveryTabId(tab),
      recoverySourcePath: result.path,
      recoveryBaseRevision: normalizeSessionDiskRevision(result.diskRevision),
      recoveryRevision,
      recoveredTemporary: true,
    };
  }
  return {
    recoveryPath: tab.recoveryPath || "",
    recoveryId: recoveryWrite?.recoveryId || recoveryTabId(tab),
    recoverySourcePath: tab.recoverySourcePath || "",
    recoveryBaseRevision: tab.recoveryBaseRevision || null,
    recoveryRevision: tab.recoveryRevision,
    recoveredTemporary: Boolean(tab.recoveryPath),
  };
}
