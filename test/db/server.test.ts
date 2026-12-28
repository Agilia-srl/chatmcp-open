// The whole server on a real Postgres, with only Meta replaced: webhooks come in over HTTP
// and are read back by an MCP client. `npm run test:db`; it empties TEST_DATABASE_URL.
import { env } from "../support/env.ts";

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { migrate, pool } from "../../src/db.ts";
import { connectNumbers, loadNumbers } from "../../src/numbers.ts";
import { startServer } from "../../src/server.ts";
import { addNumber } from "../../src/store.ts";
import { startWorker } from "../../src/worker.ts";
import { connectAgent, until } from "../support/agent.ts";
import { fakeMeta, inbound, sent, sign } from "../support/meta.ts";

const BASE = env.PUBLIC_URL;
const number = { numberId: env.META_PHONE_NUMBER_IDS, wabaId: env.META_WABA_ID };
/** In the database from before, no longer in the environment. */
const removed = { ...number, numberId: "100000000000009" };
let agent: Awaited<ReturnType<typeof connectAgent>>;
let stop: () => Promise<void>;

function deliver(body: string, signature = sign(body, env.META_APP_SECRET)): Promise<Response> {
  return fetch(`${BASE}/webhook`, {
    method: "POST",
    body,
    headers: { "x-hub-signature-256": signature },
  });
}

/** Waits for the worker: a conversation that isn't there yet is refused. */
async function conversationWith(contact: string) {
  const text = await until("the message", async () => {
    const answer = await agent.call("read_conversation", { contact });
    return answer.refused ? undefined : answer.text;
  });
  return JSON.parse(text) as {
    chat: { name: string; unread: number; canReplyFreely: boolean };
    messages: { id: string; text: string; status: string | null }[];
  };
}

before(async () => {
  await pool.query("drop schema public cascade; create schema public");
  fakeMeta(env.META_ACCESS_TOKEN);
  await migrate();
  await migrate(); // A second start changes nothing.
  await addNumber(removed.numberId, removed.wabaId);
  await loadNumbers();
  await connectNumbers({ onlyMissing: false });
  const worker = startWorker();
  const server = await startServer(worker.wake);
  agent = await connectAgent(`${BASE}/mcp`, env.MCP_TOKEN);
  stop = async () => {
    await agent.client.close();
    server.close();
    server.closeAllConnections();
    await worker.stop();
    await pool.end();
  };
});
after(() => stop());

test("a forged webhook leaves nothing behind", async () => {
  const body = inbound(number, "393330000009", { type: "text", text: { body: "forged" } });
  assert.equal((await deliver(body, sign(body, "another-secret"))).status, 401);
  const { rows } = await pool.query("select id from webhook_event");
  assert.equal(rows.length, 0);
});

test("a received message is read over MCP and answered within 24 hours", async () => {
  const body = inbound(number, "393330000001", { type: "text", text: { body: "Is it ready?" } });
  const elsewhere = inbound(removed, "393330000004", { type: "text", text: { body: "Hello" } });
  assert.equal((await deliver(elsewhere)).status, 200);
  assert.equal((await deliver(body)).status, 200);
  assert.equal((await deliver(body)).status, 200); // Meta delivers at least once.
  const { chat, messages } = await conversationWith("+39 333 000 0001");
  assert.deepEqual([chat.name, chat.unread, chat.canReplyFreely], ["Anna", 1, true]);
  assert.deepEqual(
    messages.map((message) => message.text),
    ["Is it ready?"],
  );

  // Deliveries are processed in order: the one for the removed number came first.
  const { rows } = await pool.query("select id from message where number_id = $1", [removed.numberId]);
  assert.equal(rows.length, 0);

  const reply = await agent.call("send_message", { contact: "+39 333 000 0001", text: "Yes" });
  assert.equal(reply.refused, false, reply.text);
  assert.equal(sent.at(-1)?.to, "393330000001");
  const now = await conversationWith("+39 333 000 0001");
  assert.deepEqual([now.chat.unread, now.messages.length], [0, 2]);
  const found = await agent.call("search_messages", { text: "READY" });
  assert.match(found.text, /Is it ready\?/);
});

test("outside the 24 hours only a template goes out", async () => {
  const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
  const text = { type: "text", text: { body: "Hello" } };
  await deliver(inbound(number, "393330000002", text, yesterday));
  assert.equal((await conversationWith("393330000002")).chat.canReplyFreely, false);

  const before = sent.length;
  const free = await agent.call("send_message", { contact: "393330000002", text: "Hi" });
  assert.equal(free.refused, true);
  assert.match(free.text, /within 24 hours/);
  assert.equal(sent.length, before);

  const template = { contact: "393330000002", name: "order_ready", language: "en_US" };
  assert.equal((await agent.call("send_template", template)).refused, false);
  assert.equal(sent.length, before + 1);
});

test("a photo opens through its link, and only through its link", async () => {
  const image = { id: "media-1", mime_type: "image/jpeg", caption: "Look" };
  await deliver(inbound(number, "393330000003", { type: "image", image }));
  const { messages } = await conversationWith("393330000003");
  const answer = await agent.call("get_media", { messageId: messages[0]?.id });
  const { url } = JSON.parse(answer.text) as { url: string };
  const file = await fetch(url);
  assert.equal(file.headers.get("content-type"), "image/jpeg");
  assert.equal(await file.text(), "a photo");

  assert.equal((await fetch(url.replace("/media/", "/media/1"))).status, 404);
  assert.equal((await fetch(url.replace(/expires=\d+/, "expires=9999999999"))).status, 404);
});
