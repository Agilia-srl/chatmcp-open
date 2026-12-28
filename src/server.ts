// The HTTP side: /mcp for the agent, /webhook for Meta, /media for the links get_media
// hands out, /health. Addresses can carry secrets, so they are never logged.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { createMcpHandler } from "@modelcontextprotocol/server";

import { config } from "./config.ts";
import { pool } from "./db.ts";
import { log } from "./log.ts";
import { serveMedia } from "./media.ts";
import { isSignedByMeta, sameSecret } from "./security.ts";
import { addWebhookEvent } from "./store.ts";
import { buildServer } from "./tools.ts";

/** Meta's deliveries are at most 3 MB. */
const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;

const mcp = createMcpHandler(buildServer, {
  onerror: (error) => log.warn("[mcp] request rejected", { reason: error.message }),
});

const text = (status: number, body: string) => new Response(body, { status });

/** The agent proves itself with the token in a header or, if the owner opened it, in the path. */
function serveMcp(request: Request, pathSecret: string | undefined): Promise<Response> | Response {
  if (pathSecret !== undefined) {
    if (!sameSecret(pathSecret, config.mcpUrlSecret)) {
      log.warn("[mcp] refused: wrong or disabled secret address");
      return text(404, "Not found");
    }
    return mcp.fetch(request);
  }
  const [scheme, token = ""] = (request.headers.get("authorization") ?? "").split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !sameSecret(token, config.mcpToken)) {
    log.warn("[mcp] refused: missing or wrong token");
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Missing or wrong MCP_TOKEN" } },
      { status: 401 },
    );
  }
  return mcp.fetch(request);
}

/** The handshake Meta runs when the callback URL is saved. */
function verifyWebhook(params: URLSearchParams): Response {
  if (
    params.get("hub.mode") !== "subscribe" ||
    !sameSecret(params.get("hub.verify_token") ?? "", config.meta.verifyToken)
  ) {
    log.warn("[webhook] handshake refused: wrong verify token");
    return text(403, "Forbidden");
  }
  log.info("[webhook] handshake accepted");
  return text(200, params.get("hub.challenge") ?? "");
}

async function receiveWebhook(request: Request, wake: () => void): Promise<Response> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_WEBHOOK_BYTES) return text(413, "Too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  const signature = request.headers.get("x-hub-signature-256");
  if (!isSignedByMeta(raw, signature, config.meta.appSecret)) {
    // Every delivery failing this way means a rotated or wrong META_APP_SECRET.
    log.warn("[webhook] refused: wrong signature, check META_APP_SECRET");
    return text(401, "Bad signature");
  }
  await addWebhookEvent(raw.toString("utf8"));
  wake();
  return text(200, "");
}

async function health(): Promise<Response> {
  await pool.query("select 1");
  return Response.json({ ok: true });
}

async function route(request: Request, wake: () => void): Promise<Response> {
  const url = new URL(request.url);
  const { method } = request;
  if (url.pathname === "/mcp") return serveMcp(request, undefined);
  if (url.pathname.startsWith("/mcp/")) {
    return serveMcp(request, url.pathname.slice("/mcp/".length));
  }
  if (url.pathname === "/webhook" && method === "GET") return verifyWebhook(url.searchParams);
  if (url.pathname === "/webhook" && method === "POST") return receiveWebhook(request, wake);
  if (url.pathname.startsWith("/media/") && method === "GET") return serveMedia(url);
  if (url.pathname === "/health" && method === "GET") return health();
  return text(404, "Not found");
}

/** Node's request as a web Request; aborted when the client goes away. */
function toRequest(req: IncomingMessage, res: ServerResponse): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, String(value));
  }
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(new URL(req.url ?? "/", config.publicUrl), {
    method: req.method,
    headers,
    signal: gone.signal,
    ...(hasBody && { body: Readable.toWeb(req) as ReadableStream, duplex: "half" }),
  });
}

async function respond(req: IncomingMessage, res: ServerResponse, wake: () => void) {
  let response: Response;
  try {
    response = await route(toRequest(req, res), wake);
  } catch (error) {
    log.error("[http] request failed", error, { method: req.method });
    response = text(500, "Internal error");
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return void res.end();
  // A client that leaves halfway is no error of ours.
  await pipeline(Readable.fromWeb(response.body as never), res).catch(() => undefined);
}

/** `wake` tells the worker that a delivery is waiting. */
export function startServer(wake: () => void): Promise<Server> {
  const server = createServer((req, res) => void respond(req, res, wake));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, () => resolve(server));
  });
}
