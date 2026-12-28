// chatmcp, self-hosted. Copyright (C) 2026 Agilia S.r.l.
// SPDX-License-Identifier: AGPL-3.0-only
import { config } from "./config.ts";
import { migrate, pool } from "./db.ts";
import { log } from "./log.ts";
import { connectNumbers, loadNumbers } from "./numbers.ts";
import { startServer } from "./server.ts";
import { startWorker } from "./worker.ts";

await migrate();
await loadNumbers();
const worker = startWorker();
const server = await startServer(worker.wake);
log.info("[http] listening", { port: config.port, publicUrl: config.publicUrl });

// Finish the requests and the work in flight, so an update never cuts one short.
async function shutdown(signal: string): Promise<void> {
  log.info(`[http] ${signal}, shutting down`);
  const closed = new Promise((resolve) => server.close(resolve));
  setTimeout(() => server.closeAllConnections(), 5_000).unref();
  await Promise.all([closed, worker.stop()]);
  await pool.end();
  process.exit(0);
}
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

// After listening: Meta being slow or down must not keep the webhooks out.
await connectNumbers({ onlyMissing: false });
