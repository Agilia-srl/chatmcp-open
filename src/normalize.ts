// Meta's message objects as one shape to store.
// Agents read `text`, so every kind of message gets a readable one when it has meaning.

type Json = Record<string, unknown>;

interface MediaRef {
  id: string;
  mime: string | null;
  filename: string | null;
}

interface NormalizedMessage {
  wamid: string;
  type: string;
  text: string | null;
  media: MediaRef | null;
  replyTo: string | null;
  sentAt: Date;
}

const MEDIA_TYPES = new Set(["image", "video", "audio", "document", "sticker"]);

const str = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});

function location(loc: Json): string {
  const label = [str(loc.name), str(loc.address)].filter(Boolean).join(", ");
  return `Location: ${label ? `${label} ` : ""}(${String(loc.latitude)}, ${String(loc.longitude)})`;
}

function contacts(list: unknown): string {
  const names = (Array.isArray(list) ? list : []).map((card) =>
    str(obj(obj(card).name).formatted_name),
  );
  return `Shared contacts: ${names.filter(Boolean).join(", ")}`;
}

function textOf(type: string, message: Json): string | null {
  const body = obj(message[type]);
  switch (type) {
    case "text":
      return str(body.body);
    case "reaction":
      return str(body.emoji) ? `Reacted ${String(body.emoji)}` : "Removed a reaction";
    case "location":
      return location(body);
    case "contacts":
      return contacts(message.contacts);
    case "button":
      return str(body.text);
    case "interactive":
      return str(obj(body.button_reply).title) ?? str(obj(body.list_reply).title);
    default:
      return MEDIA_TYPES.has(type) ? str(body.caption) : null;
  }
}

export function normalizeMessage(message: Json): NormalizedMessage {
  const type = str(message.type) ?? "unknown";
  const body = obj(message[type]);
  const media =
    MEDIA_TYPES.has(type) && str(body.id)
      ? { id: String(body.id), mime: str(body.mime_type), filename: str(body.filename) }
      : null;
  const replyTo = type === "reaction" ? str(body.message_id) : str(obj(message.context).id);
  return {
    wamid: String(message.id),
    type,
    text: textOf(type, message),
    media,
    replyTo,
    sentAt: new Date(Number(message.timestamp) * 1000),
  };
}

const PREVIEW_LENGTH = 120;

/** One line for chat lists. */
export function previewOf(message: { type: string; text: string | null }): string {
  if (!message.text) return `[${message.type}]`;
  const line = message.text.replace(/\s+/g, " ").trim();
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line;
}
