import { createServer } from "node:http";
import { afterAll, afterEach, beforeAll } from "vitest";

// Keep the same two origins alive for the sequential redirect matrix. Reusing
// an ephemeral port after abruptly closing a prior listener can leave a stale
// keep-alive socket in the real transport pool, before the proof reaches HTTP.
export function createOAuthRedirectPair() {
  const servers = [createServer(), createServer()];
  const origin = server => `http://127.0.0.1:${server.address().port}`;
  beforeAll(() => Promise.all(servers.map(server => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  }))));
  afterEach(() => {
    for (const server of servers) server.removeAllListeners("request");
  });
  afterAll(() => Promise.all(servers.map(server => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }))));
  return (handler, crossOrigin) => {
    for (const server of servers) server.on("request", handler);
    const source = origin(servers[0]);
    return { source, target: crossOrigin ? origin(servers[1]) : source };
  };
}
