const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const JSZip = require("jszip");
const documentModel = require("../document-model.cjs");
const assets = require("../document-assets.cjs");
const storage = require("../document-storage.cjs");
const { createDocumentAssetsRuntime } = require("../document-assets-runtime.cjs");
const { createDocumentStorageRuntime } = require("../document-storage-runtime.cjs");

// Real archive, revision, resource registry and disk I/O. Only the desktop
// protocol registration and app paths are supplied here instead of Electron.
async function openSession(root, { atomicWriteFile = storage.atomicWriteFile } = {}) {
  const shared = {
    fs, path, JSZip, randomUUID, ...storage,
    archiveLimits: storage.DEFAULT_ARCHIVE_LIMITS,
    writeDebugLog: async () => {},
  };
  let serve;
  const media = createDocumentAssetsRuntime({
    ...shared, ...assets, ...documentModel,
    ...require("../temporary-files.cjs"),
    ...require("../asset-packager.cjs"),
    nativeFs: require("node:fs"),
    pipeline, ReadableApi: Readable, ResponseApi: Response,
    assetProtocol: assets.ASSET_PROTOCOL,
    parseDocumentAssetUrl: assets.parseAssetUrl,
    protocol: { handle(_scheme, handler) { serve = handler; } },
    getTempPath: () => path.join(root, "temp"),
  });
  const documents = createDocumentStorageRuntime({
    ...shared, ...require("../document-revision.cjs"),
    app: { getPath: () => path.join(root, "profile") },
    appRoot: root, createHash, documentModel, atomicWriteFile,
    assetsFacade: media.facade,
    readSearchDocument: require("../workspace-search.cjs").readSearchDocument,
    sanitizeFilesystemName: require("../filesystem-access.cjs").sanitizeFilesystemName,
  });
  async function close() {
    await documents.shutdown().promise;
    await media.shutdown().promise;
  }
  try {
    await media.initialize();
    await documents.initializeAutosaveStorage();
    return { ...documents.facade, serve, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { openSession };
