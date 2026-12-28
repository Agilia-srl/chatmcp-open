// Against a running server, for CI: a signed webhook goes in, and its message comes out
// over MCP. It leaves a made-up conversation behind: never run it on a real installation.
// node --env-file=.env test/smoke.ts https://localhost [--only-read]
import assert from "node:assert/strict";

import { connectAgent, until } from "./support/agent.ts";
import { inbound, sign } from "./support/meta.ts";

const [base = "", mode] = process.argv.slice(2);
const {
  MCP_TOKEN = "",
  MCP_URL_SECRET = "",
  META_APP_SECRET = "",
  META_VERIFY_TOKEN = "",
  META_WABA_ID = "",
  META_PHONE_NUMBER_IDS = "",
} = process.env;
const from = "393330000001";
const text = "Is my order ready?";

const status = async (path: string, init?: RequestInit) => (await fetch(base + path, init)).status;
assert.equal(await status("/health"), 200);

if (mode !== "--only-read") {
  assert.equal(await status("/mcp", { method: "POST" }), 401);
  const wrong = { authorization: `Bearer ${"x".repeat(64)}` };
  assert.equal(await status("/mcp", { method: "POST", headers: wrong }), 401);
  assert.equal(await status(`/mcp/${"x".repeat(64)}`, { method: "POST" }), 404);
  console.log("ok: nobody gets in without the token");

  const query = `hub.mode=subscribe&hub.challenge=42&hub.verify_token=${META_VERIFY_TOKEN}`;
  assert.equal(await (await fetch(`${base}/webhook?${query}`)).text(), "42");
  const number = { numberId: META_PHONE_NUMBER_IDS, wabaId: META_WABA_ID };
  const body = inbound(number, from, { type: "text", text: { body: text } });
  const deliver = (signature: string) =>
    status("/webhook", { method: "POST", body, headers: { "x-hub-signature-256": signature } });
  assert.equal(await deliver(sign(body, "wrong")), 401);
  assert.equal(await deliver(sign(body, META_APP_SECRET)), 200);
  console.log("ok: only the signed webhook gets in");
}

const agents = [
  await connectAgent(`${base}/mcp`, MCP_TOKEN),
  await connectAgent(`${base}/mcp/${MCP_URL_SECRET}`),
];
for (const agent of agents) {
  const { tools } = await agent.client.listTools();
  assert.equal(tools.length, 13);
  const conversation = await until("the message", async () => {
    const answer = await agent.call("read_conversation", { contact: from });
    return answer.refused ? undefined : answer.text;
  });
  assert.match(conversation, new RegExp(text.replace("?", "\\?")));
  await agent.client.close();
}
console.log("ok: the message is read over MCP");
