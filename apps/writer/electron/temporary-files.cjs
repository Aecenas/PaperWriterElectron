const { constants } = require("node:fs");

// Only discard this operation's partial output. A cleanup error must never
// replace the original write failure reported by the caller.
async function discardPartialFile(fsApi, filePath) {
  try {
    await fsApi.rm(filePath, { force: true });
  } catch {
    // The system may already have removed a partial copy.
  }
}

async function copyToTemporaryFile(fsApi, sourcePath, temporaryPath) {
  try {
    await fsApi.copyFile(sourcePath, temporaryPath, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error?.code !== "EEXIST") await discardPartialFile(fsApi, temporaryPath);
    throw error;
  }
}

module.exports = { copyToTemporaryFile, discardPartialFile };
