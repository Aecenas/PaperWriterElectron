// Electron emits before-quit again when quit() resumes. Repeated requests
// during cleanup share one drain and must not start a second shutdown.
function createApplicationShutdown({
  stopServices,
  stopBackground,
  shutdownStorage,
  shutdownAssets,
  resumeQuit,
  onFailure,
}) {
  let pending = null;
  let complete = false;

  async function settle(name, task) {
    try {
      const result = await task();
      if (result?.pending) await result.promise;
    } catch {
      // Do not log arbitrary provider messages, paths or document data.
      try { await onFailure?.(name); } catch { /* Continue cleanup. */ }
    }
  }

  async function drain() {
    const stop = (tasks) => Promise.all(Object.entries(tasks).map(([name, task]) => settle(name, task)));
    await stop(stopServices);
    await stop(stopBackground);
    // A pending document mutation may still need staged images.
    await settle("storage", shutdownStorage);
    await settle("assets", shutdownAssets);
  }

  return function beforeQuit(event) {
    if (complete) return;
    event.preventDefault();
    if (!pending) {
      pending = Promise.resolve().then(drain).finally(() => {
        complete = true;
        resumeQuit();
      });
    }
    return pending;
  };
}

module.exports = { createApplicationShutdown };
