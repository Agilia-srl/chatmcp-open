// Meta's webhooks: each delivery is stored as received, then the worker turns it into chats
// and messages. Meta delivers at least once and in no particular order, so every step keeps
// the newest state whatever arrives first, and a delivery is applied whole or not at all.
import { transaction, type Db } from "./db.ts";
import { log } from "./log.ts";
import { normalizeMessage, previewOf } from "./normalize.ts";
import * as store from "./store.ts";

type Json = Record<string, unknown>;

const list = (value: unknown): Json[] =>
  Array.isArray(value)
    ? value.filter((item): item is Json => !!item && typeof item === "object")
    : [];
const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown) => (typeof value === "string" ? value : "");
const digits = (value: unknown) => str(value).replace(/\D/g, "");

/**
 * A message's statuses in the order they happen. Meta can send two in the same second in
 * either order, so a status only replaces an earlier one.
 */
const STATUS_ORDER = ["accepted", "sent", "delivered", "read", "failed"];

/** account_update events after which Meta sends nothing more for the account. */
const OFFBOARDING_EVENTS = new Set([
  "PARTNER_REMOVED",
  "PARTNER_APP_UNINSTALLED",
  "ACCOUNT_DELETED",
  "ACCOUNT_OFFBOARDED",
  "ACCOUNT_DISCONNECTED",
]);

/** Processes the oldest delivery waiting; false when there is none. */
export async function processNextEvent(): Promise<boolean> {
  let eventId: string | undefined;
  try {
    return await transaction(async (db) => {
      const event = await store.nextWebhookEvent(db);
      if (!event) return false;
      eventId = event.id;
      const known = new Set((await store.numbers()).map((number) => number.id));
      for (const entry of list(obj(event.payload).entry)) {
        for (const change of list(entry.changes)) {
          const value = obj(change.value);
          if (change.field === "messages") await onMessages(db, known, value);
          if (change.field === "account_update") await onAccountUpdate(db, str(entry.id), value);
        }
      }
      await store.markEventProcessed(db, event.id);
      return true;
    });
  } catch (error) {
    if (!eventId) throw error;
    log.error("[webhook] delivery failed", error, { eventId });
    await store.markEventFailed(eventId, String(error));
    return true;
  }
}

async function onAccountUpdate(db: Db, wabaId: string, value: Json): Promise<void> {
  const event = str(value.event);
  log.info("[webhook] account update", { event });
  if (OFFBOARDING_EVENTS.has(event)) await store.markDisconnected(db, { wabaId }, event);
}

async function onMessages(db: Db, known: Set<string>, value: Json): Promise<void> {
  const numberId = str(obj(value.metadata).phone_number_id);
  if (!known.has(numberId)) {
    log.warn("[webhook] for a number not in META_PHONE_NUMBER_IDS", { numberId });
    return;
  }
  for (const message of list(value.messages)) {
    const waId = digits(message.from);
    if (!waId) {
      log.warn("[webhook] message without a phone number skipped", { wamid: message.id });
      continue;
    }
    const { media, ...normalized } = normalizeMessage(message);
    await store.addMessage(
      db,
      {
        ...normalized,
        numberId,
        waId,
        direction: "inbound",
        mediaId: media?.id ?? null,
        mediaMime: media?.mime ?? null,
        mediaFilename: media?.filename ?? null,
        status: null,
      },
      previewOf(normalized),
    );
  }
  for (const contact of list(value.contacts)) {
    const waId = digits(contact.wa_id);
    const name = str(obj(contact.profile).name);
    if (waId && name) await store.setProfileName(db, numberId, waId, name);
  }
  for (const status of list(value.statuses)) {
    const [error] = list(status.errors);
    const detail = error
      ? [error.title, obj(error.error_data).details].filter((part) => typeof part === "string")
      : [];
    const next = str(status.status);
    await store.setMessageStatus(
      db,
      numberId,
      str(status.id),
      next,
      detail.length > 0 ? detail.join(": ") : null,
      STATUS_ORDER.slice(0, Math.max(STATUS_ORDER.indexOf(next), 0)),
    );
  }
}
