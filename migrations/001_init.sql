-- A WhatsApp number of the business; its id is Meta's phone number id.
create table number (
  id text primary key,
  waba_id text not null,
  phone text,
  name text,
  status text not null default 'DISCONNECTED' check (status in ('CONNECTED', 'DISCONNECTED')),
  connected_at timestamptz,
  disconnected_at timestamptz,
  disconnect_reason text,
  created_at timestamptz not null default now()
);

-- A person a number talks to, and where the conversation stands.
create table chat (
  number_id text not null references number (id) on delete cascade,
  -- The person's WhatsApp id: their number in international format, digits only.
  wa_id text not null,
  profile_name text,
  last_message_at timestamptz,
  -- Free-form replies are allowed for 24 hours after it.
  last_inbound_at timestamptz,
  last_preview text,
  unread integer not null default 0,
  primary key (number_id, wa_id)
);
create index chat_recent on chat (number_id, last_message_at desc);

create table message (
  id bigint generated always as identity primary key,
  number_id text not null references number (id) on delete cascade,
  wa_id text not null,
  -- Meta's message id.
  wamid text not null,
  direction text not null check (direction in ('inbound', 'outbound')),
  type text not null,
  -- The body, a caption, or a readable summary of what the message carries.
  text text,
  media_id text,
  media_mime text,
  media_filename text,
  media_stored boolean not null default false,
  media_attempts integer not null default 0,
  media_next_at timestamptz not null default now(),
  -- Outbound only: accepted, sent, delivered, read or failed.
  status text,
  error text,
  reply_to text,
  sent_at timestamptz not null,
  unique (number_id, wamid)
);
create index message_chat on message (number_id, wa_id, sent_at desc);
create index message_wamid on message (wamid);
create index message_media_queue on message (media_next_at)
  where media_id is not null and not media_stored;

-- Meta's deliveries as received: the queue the worker turns into chats and messages.
create table webhook_event (
  id bigint generated always as identity primary key,
  payload json not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  error text
);
create index webhook_event_queue on webhook_event (next_attempt_at) where processed_at is null;
