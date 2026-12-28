import { safeStorageGetItem, safeStorageSetItem } from "../safe-storage.js";
import { normalizeSessionDiskRevision } from "./revisions.js";

export const SESSION_STORAGE_KEY = "paperwriter.sessionState";

function sessionFields(state) {
  const tabs = Array.isArray(state.tabs)
    ? state.tabs
      .map((tab) => ({
        path: typeof tab?.path === "string" ? tab.path : "",
        recoveryPath: typeof tab?.recoveryPath === "string" ? tab.recoveryPath : "",
        recoveryId: typeof tab?.recoveryId === "string" ? tab.recoveryId : "",
        recoverySourcePath: typeof tab?.recoverySourcePath === "string" ? tab.recoverySourcePath : "",
        recoveryBaseRevision: normalizeSessionDiskRevision(tab?.recoveryBaseRevision),
        temporary: Boolean(tab?.temporary),
      }))
      .filter((tab) => tab.path || tab.recoveryPath)
    : [];
  return {
    folderPath: typeof state.folderPath === "string" ? state.folderPath : "",
    activePath: typeof state.activePath === "string" ? state.activePath : "",
    tabs,
    workspaceGroups: state.workspaceGroups && typeof state.workspaceGroups === "object" ? state.workspaceGroups : null,
  };
}

export function loadSessionState() {
  if (typeof window === "undefined") {
    return { folderPath: "", activePath: "", tabs: [] };
  }
  try {
    const raw = safeStorageGetItem(SESSION_STORAGE_KEY);
    return sessionFields(raw ? JSON.parse(raw) : {});
  } catch {
    return { folderPath: "", activePath: "", tabs: [] };
  }
}

export function saveSessionState(state) {
  if (typeof window === "undefined") {
    return;
  }
  safeStorageSetItem(SESSION_STORAGE_KEY, JSON.stringify({
    ...sessionFields(state),
    updatedAt: new Date().toISOString(),
  }));
}
