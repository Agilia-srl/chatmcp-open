// The connected numbers. This file is the only place that knows where they come from: the
// environment, which also holds the one token that opens them.
import { config } from "./config.ts";
import { pool } from "./db.ts";
import { notFound, Refusal } from "./errors.ts";
import { graph, GraphError } from "./graph.ts";
import { log } from "./log.ts";
import * as store from "./store.ts";

const { phoneNumberIds, wabaId } = config.meta;

/** The numbers in use. One taken out of the environment keeps its chats, and is read by naming it. */
export async function active(): Promise<store.NumberRow[]> {
  return (await store.numbers()).filter((row) => phoneNumberIds.includes(row.id));
}

/** At start: takes in the numbers in the environment, and lets go of the ones no longer there. */
export async function loadNumbers(): Promise<void> {
  for (const id of phoneNumberIds) await store.addNumber(id, wabaId);
  for (const { id } of await store.numbers()) {
    if (!phoneNumberIds.includes(id)) {
      await store.markDisconnected(pool, { id }, "Removed from META_PHONE_NUMBER_IDS");
    }
  }
}

/** Checks each number with Meta and has its webhooks sent here. */
export async function connectNumbers({ onlyMissing }: { onlyMissing: boolean }): Promise<void> {
  for (const { id, status } of await active()) {
    if (onlyMissing && status === "CONNECTED") continue;
    try {
      const info = await graph.phoneNumber(id);
      await graph.subscribeApp(wabaId);
      await store.markConnected(id, info.display_phone_number, info.verified_name ?? null);
      log.info("[numbers] connected", { numberId: id });
    } catch (error) {
      log.error("[numbers] not connected, trying again in 5 minutes", error, { numberId: id });
      // Meta out of reach says nothing about the number: only its refusal disconnects it.
      if (error instanceof GraphError && error.status < 500) {
        await store.markDisconnected(pool, { id }, error.message);
      }
    }
  }
}

export async function list() {
  return (await store.numbers()).map((row) => ({
    id: row.id,
    phone: row.phone,
    name: row.name,
    status: row.status,
    connectedAt: row.connectedAt?.toISOString() ?? null,
    disconnectedAt: row.disconnectedAt?.toISOString() ?? null,
    disconnectReason: row.disconnectReason,
  }));
}

/**
 * The number a request means: by id or by its phone number, or the only one there is. A
 * send needs it connected.
 */
export async function resolve(
  number: string | undefined,
  { connected }: { connected: boolean },
): Promise<store.NumberRow> {
  let found: store.NumberRow | undefined;
  if (number) {
    const digits = number.replace(/\D/g, "");
    found = (await store.numbers()).find(
      (row) => row.id === number || row.phone?.replace(/\D/g, "") === digits,
    );
  } else {
    const inUse = await active();
    const usable = connected ? inUse.filter((row) => row.status === "CONNECTED") : inUse;
    if (usable.length > 1) {
      throw new Refusal("Several WhatsApp numbers are connected: say which one to use.");
    }
    // Only disconnected ones left: the check below says why.
    found = usable[0] ?? inUse[0];
  }
  if (!found) throw notFound();
  if (connected && found.status !== "CONNECTED") {
    throw new Refusal(`This WhatsApp number is disconnected: ${found.disconnectReason}`);
  }
  return found;
}
