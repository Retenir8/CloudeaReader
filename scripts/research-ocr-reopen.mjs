import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [base, store] = process.argv.slice(2);
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
let target;
for (let retry = 0; retry < 50 && !target; retry++) {
  try {
    const available = await (await fetch(base + "/json/list")).json();
    target = available.find(
      ({ url, type }) => type === "page" && /tauri\.localhost/.test(url),
    );
  } catch {
    // The WebView may still be starting.
  }
  if (!target) await delay(200);
}
assert.ok(target?.webSocketDebuggerUrl);
const socket = new WebSocket(target.webSocketDebuggerUrl);
try {
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("OCR re-open check timed out")),
      18000,
    );
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Could not connect to the test WebView"));
    };
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id !== 1) return;
      clearTimeout(timer);
      if (message.error || message.result.exceptionDetails) {
        reject(
          new Error(
            JSON.stringify(message.error ?? message.result.exceptionDetails),
          ),
        );
      } else {
        resolve(message.result.result.value);
      }
    };
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: {
            returnByValue: true,
            awaitPromise: true,
            expression: `(async () => {
        const call = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
        const documents = await call("list_documents", {});
        const { id } = documents.find(({ title }) => title === "Offline OCR verification");
        const [removed, retained, marks] = await Promise.all([
          call("get_ocr_layer", { id, page: 0 }),
          call("get_ocr_layer", { id, page: 2 }),
          call("list_annotations", { document: id })
        ]);
        const resolved = await call("resolve_anchor", { anchor: marks[0].spans[0].anchor });
        return { removed, confidence: retained.confidence, revision: resolved.revision, count: marks.length };
      })()`,
          },
        }),
      );
  });
  assert.equal(result.removed, null);
  assert.ok(result.confidence > 0.7);
  assert.equal(result.revision, "pdf-region-1");
  assert.equal(result.count, 1);
  const db = await readFile(join(store, "database", "cloudeareader.db"));
  assert.notEqual(db.subarray(0, 16).toString(), "SQLite format 3\0");
  assert.ok(!db.includes(Buffer.from("Offline evidence")));
  assert.ok(!db.includes(Buffer.from("训练和评估")));
  console.log(
    "Real desktop restart reopened encrypted OCR and retained annotation coordinates without plaintext",
  );
} finally {
  socket.close();
}
