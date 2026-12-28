// Receive expanded names and call sites from node:test, including table-driven cases.
module.exports = async function* caseReporter(source) {
  for await (const { type, data } of source) {
    if (type === "test:fail") {
      process.stderr.write(String(data.details.error?.stack || data.name) + "\n");
    }
    if (type !== "test:pass" || data.details.type !== "test") continue;
    const { name, file, line, column, skip, todo } = data;
    yield JSON.stringify({ name, file, line, column, skip, todo }) + "\n";
  }
};
