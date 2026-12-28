// Reading conversations and sending: free-form messages only inside the 24-hour window that
// the person's last message opened, approved templates any time.
import { pool } from "./db.ts";
import { notFound, Refusal } from "./errors.ts";
import { graph, refused } from "./graph.ts";
import { previewOf } from "./normalize.ts";
import { active, resolve } from "./numbers.ts";
import * as store from "./store.ts";

const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ChatDTO {
  numberId: string;
  /** The person's number, international format. */
  contact: string;
  name: string | null;
  lastMessageAt: string | null;
  lastMessage: string | null;
  unread: number;
  /** Free-form replies are allowed until then; after it, only approved templates. */
  replyWindowEndsAt: string | null;
  canReplyFreely: boolean;
}

interface MessageDTO {
  id: string;
  numberId: string;
  contact: string;
  direction: "inbound" | "outbound";
  /** customer: from the person; api: sent through this server. */
  source: "customer" | "api";
  type: string;
  text: string | null;
  media: { mime: string | null; filename: string | null; stored: boolean } | null;
  status: string | null;
  error: string | null;
  replyTo: string | null;
  sentAt: string;
}

function replyWindowEnd(chat: store.ChatRow | undefined): Date | null {
  return chat?.lastInboundAt ? new Date(chat.lastInboundAt.getTime() + REPLY_WINDOW_MS) : null;
}

export function chatDTO(row: store.ChatRow): ChatDTO {
  const windowEnd = replyWindowEnd(row);
  return {
    numberId: row.numberId,
    contact: `+${row.waId}`,
    name: row.profileName,
    lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
    lastMessage: row.lastPreview,
    unread: row.unread,
    replyWindowEndsAt: windowEnd?.toISOString() ?? null,
    canReplyFreely: windowEnd !== null && windowEnd > new Date(),
  };
}

function messageDTO(row: store.MessageRow): MessageDTO {
  return {
    id: row.wamid,
    numberId: row.numberId,
    contact: `+${row.waId}`,
    direction: row.direction,
    source: row.direction === "inbound" ? "customer" : "api",
    type: row.type,
    text: row.text,
    media: row.mediaId
      ? { mime: row.mediaMime, filename: row.mediaFilename, stored: row.mediaStored }
      : null,
    status: row.status,
    error: row.error,
    replyTo: row.replyTo,
    sentAt: row.sentAt.toISOString(),
  };
}

/** A person's WhatsApp id from however their number was written. */
function waIdOf(contact: string): string {
  const waId = contact.replace(/\D/g, "");
  if (waId.length < 6) {
    throw new Refusal("That isn't a phone number in international format, like +39 333 123 4567.");
  }
  return waId;
}

async function numbersIn(number: string | undefined): Promise<string[]> {
  if (number) return [(await resolve(number, { connected: false })).id];
  return (await active()).map((row) => row.id);
}

const dateOf = (value: string | undefined) => (value ? new Date(value) : undefined);

export async function listChats(query: {
  number?: string;
  unreadOnly?: boolean;
  search?: string;
  before?: string;
  limit: number;
}): Promise<ChatDTO[]> {
  const rows = await store.chats({
    numberIds: await numbersIn(query.number),
    unreadOnly: query.unreadOnly ?? false,
    search: query.search?.trim() || undefined,
    before: dateOf(query.before),
    take: query.limit,
  });
  return rows.map(chatDTO);
}

export async function readChat(query: {
  number?: string;
  contact: string;
  before?: string;
  limit: number;
}): Promise<{ chat: ChatDTO; messages: MessageDTO[] }> {
  const { id: numberId } = await resolve(query.number, { connected: false });
  const waId = waIdOf(query.contact);
  const chat = await store.chat(numberId, waId);
  if (!chat) throw notFound();
  const rows = await store.messages({
    numberId,
    waId,
    before: dateOf(query.before),
    take: query.limit,
  });
  return { chat: chatDTO(chat), messages: rows.reverse().map(messageDTO) };
}

export async function search(query: {
  text: string;
  number?: string;
  contact?: string;
  limit: number;
}): Promise<MessageDTO[]> {
  const rows = await store.searchMessages({
    numberIds: await numbersIn(query.number),
    text: query.text,
    waId: query.contact ? waIdOf(query.contact) : undefined,
    take: query.limit,
  });
  return rows.map(messageDTO);
}

export async function status(wamid: string): Promise<MessageDTO> {
  const row = await store.messageByWamid(wamid);
  if (!row) throw notFound();
  return messageDTO(row);
}

export async function markRead(input: { number?: string; contact: string }): Promise<void> {
  const { id: numberId } = await resolve(input.number, { connected: true });
  const waId = waIdOf(input.contact);
  const latest = await store.latestInbound(numberId, waId);
  if (!latest) throw notFound();
  await graph.markRead(numberId, latest.wamid).catch(refused);
  await store.clearUnread(numberId, waId);
}

interface Outgoing {
  type: string;
  text: string | null;
  replyTo?: string;
  mediaFilename?: string;
  payload: object;
  needsWindow: boolean;
}

async function send(
  to: { number?: string; contact: string },
  outgoing: Outgoing,
): Promise<MessageDTO> {
  const { id: numberId } = await resolve(to.number, { connected: true });
  const waId = waIdOf(to.contact);
  if (outgoing.needsWindow) {
    const chat = await store.chat(numberId, waId);
    const windowEnd = replyWindowEnd(chat);
    if (!windowEnd || windowEnd <= new Date()) {
      const last = chat?.lastInboundAt?.toISOString() ?? "never";
      throw new Refusal(
        "Free-form messages are allowed only within 24 hours of the person's last message " +
          `(last one: ${last}). Send an approved template instead.`,
      );
    }
  }
  const wamid = await graph
    .sendMessage(numberId, {
      to: waId,
      ...outgoing.payload,
      ...(outgoing.replyTo && { context: { message_id: outgoing.replyTo } }),
    })
    .catch(refused);
  await store.addMessage(
    pool,
    {
      numberId,
      waId,
      wamid,
      direction: "outbound",
      type: outgoing.type,
      text: outgoing.text,
      mediaId: null,
      mediaMime: null,
      mediaFilename: outgoing.mediaFilename ?? null,
      status: "accepted",
      replyTo: outgoing.replyTo ?? null,
      sentAt: new Date(),
    },
    previewOf(outgoing),
  );
  return status(wamid);
}

export function sendText(input: {
  number?: string;
  contact: string;
  text: string;
  replyTo?: string;
}): Promise<MessageDTO> {
  return send(input, {
    type: "text",
    text: input.text,
    replyTo: input.replyTo,
    payload: { type: "text", text: { body: input.text, preview_url: true } },
    needsWindow: true,
  });
}

export function sendMedia(input: {
  number?: string;
  contact: string;
  kind: "image" | "video" | "audio" | "document";
  url: string;
  caption?: string;
  filename?: string;
  replyTo?: string;
}): Promise<MessageDTO> {
  const media = {
    link: input.url,
    ...(input.caption && input.kind !== "audio" && { caption: input.caption }),
    ...(input.filename && input.kind === "document" && { filename: input.filename }),
  };
  return send(input, {
    type: input.kind,
    text: input.caption ?? null,
    replyTo: input.replyTo,
    mediaFilename: input.filename,
    payload: { type: input.kind, [input.kind]: media },
    needsWindow: true,
  });
}

export function sendTemplate(input: {
  number?: string;
  contact: string;
  name: string;
  language: string;
  components?: unknown[];
}): Promise<MessageDTO> {
  return send(input, {
    type: "template",
    text: `Template: ${input.name}`,
    payload: {
      type: "template",
      template: {
        name: input.name,
        language: { code: input.language },
        ...(input.components?.length && { components: input.components }),
      },
    },
    needsWindow: false,
  });
}
