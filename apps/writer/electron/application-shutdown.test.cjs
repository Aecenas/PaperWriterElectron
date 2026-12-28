const assert = require("node:assert/strict");
const test = require("node:test");
const { createApplicationShutdown } = require("./application-shutdown.cjs");

test("repeated quit drains services, worker tasks and storage once before releasing assets", async () => {
  const events = [];
  const event = { preventDefault: () => events.push("blocked") };
  const storage = Promise.withResolvers();
  const started = Promise.withResolvers();
  const workers = Promise.withResolvers();
  const stopping = Promise.withResolvers();
  const beforeQuit = createApplicationShutdown({
    stopServices: {
      dictionary() { events.push("dictionary"); throw new Error("private data"); },
      async composition() { events.push("composition"); },
    },
    stopBackground: {
      async research() {
        stopping.resolve();
        await workers.promise;
        events.push("research");
      },
    },
    shutdownStorage() {
      events.push("storage");
      started.resolve();
      return { pending: true, started: false, promise: storage.promise };
    },
    shutdownAssets() {
      events.push("assets");
      return { pending: true, promise: Promise.reject(new Error("already gone")) };
    },
    onFailure: (name) => events.push("failed-" + name),
    resumeQuit() {
      events.push("resume");
      assert.equal(beforeQuit(event), undefined);
    },
  });
  const initial = beforeQuit(event);
  assert.equal(beforeQuit(event), initial);
  await stopping.promise;
  assert.ok(!events.includes("storage"));
  workers.resolve();
  await started.promise;
  assert.ok(!events.includes("assets"));
  assert.equal(beforeQuit(event), initial);
  storage.resolve();
  await initial;
  assert.deepEqual(events, [
    "blocked", "blocked", "dictionary", "failed-dictionary", "composition",
    "research", "storage", "blocked", "assets", "failed-assets", "resume",
  ]);
});
