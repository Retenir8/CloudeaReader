import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { Readable } from "node:stream";

export async function liveModelRelay(target) {
  assert.match(target, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  const requests = [];
  const server = createServer(async (request, response) => {
    const controller = new AbortController();
    response.on("close", () => controller.abort());
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      requests.push(JSON.parse(body.toString("utf8")));
      const upstream = await fetch(target + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: controller.signal,
      });
      response.writeHead(upstream.status, {
        "Content-Type":
          upstream.headers.get("content-type") ?? "text/event-stream",
      });
      Readable.fromWeb(upstream.body)
        .on("error", () => response.destroy())
        .pipe(response);
    } catch {
      if (!response.destroyed) {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      }
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
