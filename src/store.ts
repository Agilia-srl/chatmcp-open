// Every query. Functions the worker runs inside its transaction take the connection first.
import { pool, type Db } from "./db.ts";

/** Attempts at a webhook delivery or a media download before leaving it alone. */
const MAX_ATTEMPTS = 6;
/** 5, 10, 20… seconds after each failure. */
const retryAt = (attempts: string) => `now() + interval '5 seconds' * power(2, ${attempts})`;

// ─── Numbers ──────────────────────────────────────────────────────────────────

export interface NumberRow {
  /** Meta's id of the number: what webhooks name and sends address. */
  id: string;
  wabaId: string;
  phone: string | null;
  name: string | null;
  status: "CONNECTED" | "DISCONNECTED";
  connectedAt: Date | null;
  disconnectedAt: Date | null;
  disconnectReason: string | null;
}

const NUMBER = `id, waba_id as "wabaId", phone, name, status, connected_at as "connectedAt",
  disconnected_at as "disconnectedAt", disconnect_reason as "disconnectReason"`;

export async function numbers(): Promise<NumberRow[]> {
  return (await pool.query<NumberRow>(`select ${NUMBER} from number order by created_at, id`)).rows;
}

/** Known from now on, so its webhooks are kept even before Meta has confirmed it. */
export async function addNumber(id: string, wabaId: string): Promise<void> {
  await pool.query(
    `insert into number (id, waba_id, disconnect_reason) values ($1, $2, 'Not checked with Meta yet')
     on conflict (id) do update set waba_id = excluded.waba_id`,
    [id, wabaId],
  );
}

export async function markConnected(id: string, phone: string, name: string | null): Promise<void> {
  await pool.query(
    `update number set phone = $2, name = $3, status = 'CONNECTED', disconnected_at = null,
       disconnect_reason = null,
       connected_at = case when status = 'CONNECTED' then connected_at else now() end
     where id = $1`,
    [id, phone, name],
  );
}

export async function markDisconnected(
  db: Db,
  by: { id: string } | { wabaId: string },
  reason: string,
): Promise<void> {
  const [column, value] = "id" in by ? ["id", by.id] : ["waba_id", by.wabaId];
  await db.query(
    `update number set status = 'DISCONNECTED', disconnect_reason = $2,
       disconnected_at = coalesce(disconnected_at, now())
     where ${column} = $1`,
    [value, reason],
  );
}

// ─── Chats ────────────────────────────────────────────────────────────────────

export interface ChatRow {
  numberId: string;
  waId: string;
  profileName: string | null;
  lastMessageAt: Date | null;
  lastInboundAt: Date | null;
  lastPreview: string | null;
  unread: number;
}

const CHAT = `number_id as "numberId", wa_id as "waId", profile_name as "profileName",
  last_message_at as "lastMessageAt", last_inbound_at as "lastInboundAt",
  last_preview as "lastPreview", unread`;

export async function setProfileName(
  db: Db,
  numberId: string,
  waId: string,
  name: string,
): Promise<void> {
  await db.query(
    `insert into chat (number_id, wa_id, profile_name) values ($1, $2, $3)
     on conflict (number_id, wa_id) do update set profile_name = excluded.profile_name`,
    [numberId, waId, name],
  );
}

/**
 * Moves the chat forward to a message: only a newer one replaces the last message, and only
 * a newer one from the person moves the reply window, whatever order they arrive in.
 */
async function moveChat(
  db: Db,
  message: { numberId: string; waId: string; sentAt: Date; inbound: boolean; preview: string },
): Promise<void> {
  await db.query(
    `insert into chat (number_id, wa_id, last_message_at, last_inbound_at, last_preview, unread)
     values ($1, $2, $3::timestamptz, case when $4::boolean then $3::timestamptz end, $5,
       case when $4 then 1 else 0 end)
     on conflict (number_id, wa_id) do update set
       last_preview = case when chat.last_message_at > excluded.last_message_at
         then chat.last_preview else excluded.last_preview end,
       last_message_at = greatest(chat.last_message_at, excluded.last_message_at),
       last_inbound_at = greatest(chat.last_inbound_at, excluded.last_inbound_at),
       unread = case when $4 then chat.unread + 1 else 0 end`,
    [message.numberId, message.waId, message.sentAt, message.inbound, message.preview],
  );
}

export async function clearUnread(numberId: string, waId: string): Promise<void> {
  await pool.query("update chat set unread = 0 where number_id = $1 and wa_id = $2", [
    numberId,
    waId,
  ]);
}

export async function chat(numberId: string, waId: string): Promise<ChatRow | undefined> {
  const { rows } = await pool.query<ChatRow>(
    `select ${CHAT} from chat where number_id = $1 and wa_id = $2`,
    [numberId, waId],
  );
  return rows[0];
}

export async function chats(query: {
  numberIds: string[];
  unreadOnly: boolean;
  search?: string;
  before?: Date;
  take: number;
}): Promise<ChatRow[]> {
  const { rows } = await pool.query<ChatRow>(
    `select ${CHAT} from chat
     where number_id = any($1) and last_message_at is not null
       and ($2::timestamptz is null or last_message_at < $2)
       and (not $3::boolean or unread > 0)
       and ($4::text is null or strpos(wa_id, $5::text) > 0
         or strpos(lower(profile_name), lower($4)) > 0)
     order by last_message_at desc limit $6`,
    [
      query.numberIds,
      query.before,
      query.unreadOnly,
      query.search,
      query.search?.replace(/\D/g, "") || query.search,
      query.take,
    ],
  );
  return rows;
}

// ─── Messages ─────────────────────────────────────────────────────────────────

export interface NewMessage {
  numberId: string;
  waId: string;
  wamid: string;
  direction: "inbound" | "outbound";
  type: string;
  text: string | null;
  mediaId: string | null;
  mediaMime: string | null;
  mediaFilename: string | null;
  status: string | null;
  replyTo: string | null;
  sentAt: Date;
}

export interface MessageRow extends NewMessage {
  id: string;
  mediaStored: boolean;
  error: string | null;
}

const MESSAGE = `id, number_id as "numberId", wa_id as "waId", wamid, direction, type, text,
  media_id as "mediaId", media_mime as "mediaMime", media_filename as "mediaFilename",
  media_stored as "mediaStored", status, error, reply_to as "replyTo", sent_at as "sentAt"`;

/** Skips a message already stored (Meta delivers at least once); a new one moves its chat. */
export async function addMessage(db: Db, message: NewMessage, preview: string): Promise<void> {
  const { rowCount } = await db.query(
    `insert into message (number_id, wa_id, wamid, direction, type, text, media_id, media_mime,
       media_filename, status, reply_to, sent_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (number_id, wamid) do nothing`,
    [
      message.numberId,
      message.waId,
      message.wamid,
      message.direction,
      message.type,
      message.text,
      message.mediaId,
      message.mediaMime,
      message.mediaFilename,
      message.status,
      message.replyTo,
      message.sentAt,
    ],
  );
  if (rowCount === 0) return;
  await moveChat(db, { ...message, inbound: message.direction === "inbound", preview });
}

/** `replaces`: the statuses it may take the place of, so an older one never wins. */
export async function setMessageStatus(
  db: Db,
  numberId: string,
  wamid: string,
  status: string,
  error: string | null,
  replaces: string[],
): Promise<void> {
  await db.query(
    `update message set status = $3, error = $4
     where number_id = $1 and wamid = $2 and (status is null or status = any($5))`,
    [numberId, wamid, status, error, replaces],
  );
}

async function oneMessage(where: string, values: unknown[]): Promise<MessageRow | undefined> {
  const { rows } = await pool.query<MessageRow>(
    `select ${MESSAGE} from message where ${where} limit 1`,
    values,
  );
  return rows[0];
}

export const messageByWamid = (wamid: string) => oneMessage("wamid = $1", [wamid]);

export const messageById = (id: string) => oneMessage("id = $1", [id]);

export const latestInbound = (numberId: string, waId: string) =>
  oneMessage(
    "number_id = $1 and wa_id = $2 and direction = 'inbound' order by sent_at desc, id desc",
    [numberId, waId],
  );

/** Newest first. */
export async function messages(query: {
  numberId: string;
  waId: string;
  before?: Date;
  take: number;
}): Promise<MessageRow[]> {
  const { rows } = await pool.query<MessageRow>(
    `select ${MESSAGE} from message
     where number_id = $1 and wa_id = $2 and ($3::timestamptz is null or sent_at < $3)
     order by sent_at desc, id desc limit $4`,
    [query.numberId, query.waId, query.before, query.take],
  );
  return rows;
}

export async function searchMessages(query: {
  numberIds: string[];
  text: string;
  waId?: string;
  take: number;
}): Promise<MessageRow[]> {
  const { rows } = await pool.query<MessageRow>(
    `select ${MESSAGE} from message
     where number_id = any($1) and strpos(lower(text), lower($2::text)) > 0
       and ($3::text is null or wa_id = $3)
     order by sent_at desc limit $4`,
    [query.numberIds, query.text, query.waId, query.take],
  );
  return rows;
}

// ─── Media downloads: messages whose file isn't on disk yet ───────────────────

export const nextMedia = () =>
  oneMessage(
    `media_id is not null and not media_stored and media_next_at <= now()
       and media_attempts < ${MAX_ATTEMPTS} order by media_next_at`,
    [],
  );

export async function markMediaStored(id: string): Promise<void> {
  await pool.query("update message set media_stored = true where id = $1", [id]);
}

/** `final`: Meta no longer has it, so another attempt can't bring it back. */
export async function markMediaFailed(id: string, final: boolean): Promise<void> {
  await pool.query(
    `update message set media_next_at = ${retryAt("media_attempts")},
       media_attempts = case when $2::boolean then ${MAX_ATTEMPTS} else media_attempts + 1 end
     where id = $1`,
    [id, final],
  );
}

// ─── Webhook deliveries ───────────────────────────────────────────────────────

export async function addWebhookEvent(payload: string): Promise<void> {
  await pool.query("insert into webhook_event (payload) values ($1)", [payload]);
}

/** The oldest delivery due, locked until the transaction ends. */
export async function nextWebhookEvent(
  db: Db,
): Promise<{ id: string; payload: unknown } | undefined> {
  const { rows } = await db.query<{ id: string; payload: unknown }>(
    `select id, payload from webhook_event
     where processed_at is null and next_attempt_at <= now() and attempts < ${MAX_ATTEMPTS}
     order by id limit 1 for update skip locked`,
  );
  return rows[0];
}

export async function markEventProcessed(db: Db, id: string): Promise<void> {
  await db.query("update webhook_event set processed_at = now(), error = null where id = $1", [id]);
}

export async function markEventFailed(id: string, error: string): Promise<void> {
  await pool.query(
    `update webhook_event set attempts = attempts + 1, error = $2,
       next_attempt_at = ${retryAt("attempts")} where id = $1`,
    [id, error],
  );
}

export async function deleteOldEvents(): Promise<void> {
  await pool.query("delete from webhook_event where processed_at < now() - interval '7 days'");
}
