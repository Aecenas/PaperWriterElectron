const fs = require("node:fs/promises");
const path = require("node:path");
const { atomicWriteFile } = require("../document-storage.cjs");
const { openSession } = require("./storage-session.cjs");

// Standalone child of the integration test. Exit inside atomicWriteFile
// without running any finally blocks or application shutdown handlers.
async function interruptSave(boundary) {
  const root = process.cwd();
  if (!path.basename(root).startsWith("paperwriter-fault-")) throw new Error("Expected a disposable test directory");
  const file = path.join(root, "信笺.letterpaper");
  const session = await openSession(root, {
    atomicWriteFile: (target, data) => atomicWriteFile(target, data, {
      fsApi: {
        ...fs,
        async rename(source, destination) {
          if (boundary === "before") process.exit(71);
          await fs.rename(source, destination);
          if (boundary === "after") process.exit(72);
        },
      },
    }),
  });
  const draft = await session.loadAutosave();
  if (!draft.exists) throw new Error("Missing recovery fixture");
  await session.savePaperDocument(file, draft.document);
  throw new Error("Save boundary was not reached");
}

interruptSave(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
