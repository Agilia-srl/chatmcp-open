// Who gets in, and when a free-form reply may go out: everything that needs no database.
import { env } from "./support/env.ts";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { Server } from "node:http";
import { after, before, test } from "node:test";

import { problemsIn } from "../src/config.ts";
import { chatDTO } from "../src/messages.ts";
import { startServer } from "../src/server.ts";
import { connectAgent } from "./support/agent.ts";
import { inbound, sign } from "./support/meta.ts";

let server: Server;
before(async () => {
  server = await startServer(() => {});
});
after(() => {
  server.close();
  server.closeAllConnections();
});

test("the server doesn't start without a long MCP token", () => {
  assert.deepEqual(problemsIn(env), []);
  assert.match(problemsIn({ ...env, MCP_URL_SECRET: "short" }).join(), /at least 32 characters/);
  for (const [token, reason] of [
    ["", /MCP_TOKEN is missing/],
    ["short", /MCP_TOKEN must be at least 32 characters/],
  ] as const) {
    const run = spawnSync(process.execPath, ["src/index.ts"], {
      env: { ...env, MCP_TOKEN: token },
      encoding: "utf8",
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, reason);
  }
});

test("/mcp refuses everything without the token", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const ask = (path: string, authorization?: string) =>
    fetch(env.PUBLIC_URL + path, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(authorization !== undefined && { authorization }),
      },
    });
  for (const wrong of [undefined, "", "Bearer", "Bearer ", "Bearer wrong", env.MCP_TOKEN]) {
    const response = await ask("/mcp", wrong);
    assert.equal(response.status, 401, `authorization: ${wrong}`);
    assert.equal(response.headers.get("www-authenticate"), null);
  }
  assert.equal((await ask("/mcp/")).status, 404);
  assert.equal((await ask(`/mcp/${env.MCP_TOKEN}`)).status, 404);
  assert.equal((await ask("/mcp", `Bearer ${env.MCP_TOKEN}`)).status, 200);
  assert.equal((await ask(`/mcp/${env.MCP_URL_SECRET}`)).status, 200);
});

test("an MCP client with the token sees every tool", async () => {
  for (const agent of [
    await connectAgent(`${env.PUBLIC_URL}/mcp`, env.MCP_TOKEN),
    await connectAgent(`${env.PUBLIC_URL}/mcp/${env.MCP_URL_SECRET}`),
  ]) {
    const { tools } = await agent.client.listTools();
    assert.equal(tools.length, 13);
    await agent.client.close();
  }
  await assert.rejects(connectAgent(`${env.PUBLIC_URL}/mcp`));
});

test("a webhook without Meta's signature is refused", async () => {
  const number = { numberId: env.META_PHONE_NUMBER_IDS, wabaId: env.META_WABA_ID };
  const body = inbound(number, "393330000009", { type: "text", text: { body: "forged" } });
  const deliver = (sent: string, signature: string) =>
    fetch(`${env.PUBLIC_URL}/webhook`, {
      method: "POST",
      body: sent,
      headers: { "x-hub-signature-256": signature },
    });
  assert.equal((await deliver(body, sign(body, "another-secret"))).status, 401);
  assert.equal((await deliver(body, "")).status, 401);
  assert.equal((await deliver(`${body} `, sign(body, env.META_APP_SECRET))).status, 401);

  const handshake = (token: string) =>
    fetch(`${env.PUBLIC_URL}/webhook?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${token}`);
  assert.equal((await handshake("wrong")).status, 403);
  assert.equal(await (await handshake(env.META_VERIFY_TOKEN)).text(), "42");
});

test("free-form replies end 24 hours after the person's last message", () => {
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
  const chat = { numberId: "1", waId: "2", profileName: null, lastPreview: null, unread: 0 };
  const canReply = (lastInboundAt: Date | null) =>
    chatDTO({ ...chat, lastMessageAt: new Date(), lastInboundAt }).canReplyFreely;
  assert.equal(canReply(hoursAgo(23.9)), true);
  assert.equal(canReply(hoursAgo(24.1)), false);
  assert.equal(canReply(null), false);
});
