// Meta's Graph API, the only way out to WhatsApp. Every call answers or throws a GraphError
// carrying Meta's own explanation, which agents can act on.
import { config } from "./config.ts";
import { Refusal } from "./errors.ts";
import { log } from "./log.ts";

const TOKEN_INVALID = 190;

export class GraphError extends Error {
  readonly status: number;
  readonly code: number | null;

  constructor(status: number, message: string, code: number | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Meta's refusal, shown to the caller in Meta's words: agents can often fix the request. */
export function refused(error: unknown): never {
  if (!(error instanceof GraphError)) throw error;
  const hint =
    error.code === TOKEN_INVALID
      ? " The server's owner has to put a new META_ACCESS_TOKEN in .env and restart it."
      : "";
  throw new Refusal(`WhatsApp refused it: ${error.message}${hint}`);
}

interface Call {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  query?: Record<string, string | undefined>;
}

const authorization = () => ({ authorization: `Bearer ${config.meta.accessToken}` });

async function call<T>(path: string, { method = "GET", body, query = {} }: Call = {}): Promise<T> {
  const url = new URL(`https://graph.facebook.com/${config.meta.graphVersion}/${path}`);
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  const response = await fetch(url, {
    method,
    headers: {
      ...authorization(),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const answer = (await response.json().catch(() => ({}))) as {
    error?: { message?: string; error_user_msg?: string; code?: number };
  };
  if (!response.ok || answer.error) {
    const { error_user_msg, message, code = null } = answer.error ?? {};
    // "Malformed access token …" repeats the token.
    const reason = (error_user_msg ?? message ?? `Meta answered ${response.status}`)
      .replaceAll(config.meta.accessToken, "[token]")
      .replace(/\bEAA\w+/g, "[token]");
    log.warn("[meta] call refused", { method, path, status: response.status, code, reason });
    throw new GraphError(response.status, reason, code);
  }
  return answer as T;
}

export interface Template {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  components: unknown[];
  rejected_reason?: string;
}

const TEMPLATE_FIELDS = "id,name,language,status,category,components,rejected_reason";

export const graph = {
  /** Has Meta send this account's webhooks to the app the token belongs to. */
  async subscribeApp(wabaId: string): Promise<void> {
    await call(`${wabaId}/subscribed_apps`, { method: "POST" });
  },

  /** Puts a number on the Cloud API; the PIN becomes, or has to match, its two-step PIN. */
  async register(phoneNumberId: string, pin: string): Promise<void> {
    await call(`${phoneNumberId}/register`, {
      method: "POST",
      body: { messaging_product: "whatsapp", pin },
    });
  },

  phoneNumber(
    phoneNumberId: string,
  ): Promise<{ display_phone_number: string; verified_name?: string }> {
    return call(phoneNumberId, { query: { fields: "display_phone_number,verified_name" } });
  },

  /** Sends one message; answers its wamid. */
  async sendMessage(phoneNumberId: string, message: object): Promise<string> {
    const answer = await call<{ messages?: { id: string }[] }>(`${phoneNumberId}/messages`, {
      method: "POST",
      body: { messaging_product: "whatsapp", recipient_type: "individual", ...message },
    });
    const wamid = answer.messages?.[0]?.id;
    if (!wamid) throw new GraphError(502, "Meta accepted the message without an id", null);
    return wamid;
  },

  async markRead(phoneNumberId: string, wamid: string): Promise<void> {
    await call(`${phoneNumberId}/messages`, {
      method: "POST",
      body: { messaging_product: "whatsapp", status: "read", message_id: wamid },
    });
  },

  /** A media file's content: Meta's link to it lasts minutes and needs the token too. */
  async downloadMedia(mediaId: string): Promise<ReadableStream<Uint8Array>> {
    const media = await call<{ url: string }>(mediaId);
    const response = await fetch(media.url, {
      headers: authorization(),
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!response.ok || !response.body) {
      log.warn("[meta] media refused", { mediaId, status: response.status });
      throw new GraphError(response.status, "Meta refused the media file", null);
    }
    return response.body;
  },

  async templates(wabaId: string, name?: string): Promise<Template[]> {
    const templates: Template[] = [];
    let after: string | undefined;
    do {
      const page: {
        data: Template[];
        paging?: { cursors?: { after?: string }; next?: string };
      } = await call(`${wabaId}/message_templates`, {
        query: { fields: TEMPLATE_FIELDS, limit: "100", name, after },
      });
      templates.push(...page.data);
      after = page.paging?.next ? page.paging.cursors?.after : undefined;
    } while (after);
    return templates;
  },

  createTemplate(
    wabaId: string,
    template: { name: string; language: string; category: string; components: unknown[] },
  ): Promise<{ id: string; status: string; category: string }> {
    return call(`${wabaId}/message_templates`, { method: "POST", body: template });
  },

  async deleteTemplate(wabaId: string, name: string): Promise<void> {
    await call(`${wabaId}/message_templates`, { method: "DELETE", query: { name } });
  },
};
