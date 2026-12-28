// Meta as the server meets it: the Graph API behind `fetch`, and signed webhooks.
import { createHmac, randomUUID } from "node:crypto";

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => Response.json(body, { status });

export const sent: Record<string, unknown>[] = [];

/** Answers the calls to Meta; every other request goes out as usual. */
export function fakeMeta(token: string): void {
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "media.meta.test") return Promise.resolve(new Response("a photo"));
    if (url.hostname !== "graph.facebook.com") return realFetch(input, init);
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${token}`) {
      return Promise.resolve(json({ error: { message: "Invalid token", code: 190 } }, 401));
    }
    const [, , id, edge] = url.pathname.split("/");
    if (edge === "messages") {
      sent.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return Promise.resolve(json({ messages: [{ id: `wamid.sent.${sent.length}` }] }));
    }
    if (edge === "message_templates") return Promise.resolve(json({ data: [] }));
    if (edge === "subscribed_apps") return Promise.resolve(json({ success: true }));
    if (id?.startsWith("media-")) {
      return Promise.resolve(json({ url: "https://media.meta.test/file", mime_type: "image/jpeg" }));
    }
    return Promise.resolve(
      json({ display_phone_number: "+1 555 010 0000", verified_name: "Test Shop" }),
    );
  };
}

export const sign = (body: string, appSecret: string) =>
  `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`;

/** A webhook as Meta sends it, with one message from a person. */
export function inbound(
  to: { numberId: string; wabaId: string },
  from: string,
  message: Record<string, unknown>,
  at = new Date(),
): string {
  const timestamp = String(Math.floor(at.getTime() / 1000));
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: to.wabaId,
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550100000", phone_number_id: to.numberId },
              contacts: [{ profile: { name: "Anna" }, wa_id: from }],
              messages: [{ from, id: `wamid.in.${randomUUID()}`, timestamp, ...message }],
            },
          },
        ],
      },
    ],
  });
}
