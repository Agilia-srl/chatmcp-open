// The files people send, copied to disk while Meta still serves them, and the short-lived
// links that open them.
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { config } from "./config.ts";
import { Refusal } from "./errors.ts";
import { graph, GraphError } from "./graph.ts";
import { log } from "./log.ts";
import { mediaSignature, sameSecret } from "./security.ts";
import * as store from "./store.ts";

const LINK_SECONDS = 15 * 60;

const folder = path.join(config.dataDir, "media");
const fileOf = (messageId: string) => path.join(folder, messageId);

async function download(message: store.MessageRow): Promise<void> {
  const body = await graph.downloadMedia(message.mediaId ?? "");
  await mkdir(folder, { recursive: true });
  const partial = `${fileOf(message.id)}.${randomUUID()}.part`;
  try {
    await pipeline(Readable.fromWeb(body as never), createWriteStream(partial));
    await rename(partial, fileOf(message.id));
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  await store.markMediaStored(message.id);
}

/** Downloads the next file waiting; false when there is none. */
export async function downloadNextMedia(): Promise<boolean> {
  const message = await store.nextMedia();
  if (!message) return false;
  try {
    await download(message);
  } catch (error) {
    log.error("[media] download failed", error, { wamid: message.wamid });
    // Expired or deleted on Meta's side: retrying can't bring it back.
    const final = error instanceof GraphError && error.status >= 400 && error.status < 500;
    await store.markMediaFailed(message.id, final);
  }
  return true;
}

/** A link to the message's media file, valid for 15 minutes. */
export async function mediaLink(wamid: string): Promise<{ url: string; mime: string | null }> {
  const unavailable = () =>
    new Refusal("This message has no media file, or WhatsApp no longer serves it.");
  const message = await store.messageByWamid(wamid);
  if (!message?.mediaId) throw unavailable();
  if (!message.mediaStored) {
    await download(message).catch((error: unknown) => {
      if (error instanceof GraphError) throw unavailable();
      throw error;
    });
  }
  const expires = String(Math.floor(Date.now() / 1000) + LINK_SECONDS);
  const url = new URL(`/media/${message.id}`, config.publicUrl);
  url.searchParams.set("expires", expires);
  url.searchParams.set("signature", mediaSignature(message.id, expires, config.mcpToken));
  return { url: url.href, mime: message.mediaMime };
}

/** Answers a media link: the file, or 404 for anything altered, expired or missing. */
export async function serveMedia(url: URL): Promise<Response> {
  const id = url.pathname.slice("/media/".length);
  const expires = url.searchParams.get("expires") ?? "";
  const signature = url.searchParams.get("signature") ?? "";
  const valid =
    sameSecret(signature, mediaSignature(id, expires, config.mcpToken)) &&
    Number(expires) > Date.now() / 1000;
  const message = valid ? await store.messageById(id) : undefined;
  const size = message && (await stat(fileOf(id)).catch(() => undefined))?.size;
  if (!message || size === undefined) return new Response("Not found", { status: 404 });
  const name = encodeURIComponent(message.mediaFilename ?? `${message.type}-${id}`);
  return new Response(Readable.toWeb(createReadStream(fileOf(id))) as ReadableStream, {
    headers: {
      "content-type": message.mediaMime ?? "application/octet-stream",
      "content-length": String(size),
      "content-disposition": `inline; filename*=UTF-8''${name}`,
      // A stranger sent this file: a browser must never run it as a page of this domain.
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
}
