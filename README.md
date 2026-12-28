# chatmcp, self-hosted

An MCP server that connects your AI agent to the WhatsApp Business Platform, through Meta's official Cloud API. Your agent reads the conversations of your business, replies within 24 hours and sends approved templates.

It runs on your own machine, for one owner: one process, one Postgres database, one secret token. No accounts, no tracking.

**You need a dedicated phone number**: one that isn't active on WhatsApp, neither in the normal app nor in the WhatsApp Business app. If you want to keep your number in the WhatsApp Business app, Meta requires an approved Tech Provider: use [chatmcp.dev](https://chatmcp.dev), or apply to Meta yourself.

## Quick start

The easiest way is to let a coding agent do it. Open one on your server, such as Claude Code, and paste this:

```text
Install this WhatsApp MCP server on this machine for me, following the instructions in https://github.com/Agilia-srl/chatmcp-open/blob/main/INSTALL.md
```

[INSTALL.md](INSTALL.md) is written for agents: yours does the server part, and stops to tell you what only you can do, like logging in to Meta.

By hand:

1. Get a Linux server with Docker, and a domain that points to it. Meta delivers messages only to a public HTTPS address.
2. Do the Meta part: create an app, add your number, create a system user token. Your own numbers need no App Review.

   > **Or skip all of this.** [chatmcp.dev](https://chatmcp.dev) is the hosted version, by the same authors: you connect your number with Meta's own signup, keep it in the WhatsApp Business app, and there is nothing to host.

3. Fill in `.env` and start it:

   ```sh
   git clone https://github.com/Agilia-srl/chatmcp-open.git && cd chatmcp-open
   cp .env.example .env    # every value is explained there and in INSTALL.md
   docker compose build
   docker compose run --rm --no-deps app node src/register.ts    # once: puts your number on the Cloud API
   docker compose up -d --wait
   ```

4. Enter `https://YOUR_DOMAIN/webhook` and your verify token in Meta's webhook form, and subscribe to the fields `messages` and `account_update`.
5. Publish the Meta app: until then, messages from real people may not arrive.

Steps 5, 7 and 8 of [INSTALL.md](INSTALL.md) have the details.

`docker-compose.yml` runs the server, Postgres and Caddy, which gets the HTTPS certificate. If you already have a reverse proxy, leave `COMPOSE_PROFILES` empty and point yours to `127.0.0.1:3000`.

## Connect your agent

The address is `https://YOUR_DOMAIN/mcp` (Streamable HTTP). The agent sends `MCP_TOKEN` in a header: `Authorization: Bearer <MCP_TOKEN>`. Without it, every request gets a `401`.

```sh
# Claude Code
claude mcp add --transport http chatmcp https://YOUR_DOMAIN/mcp --header "Authorization: Bearer $MCP_TOKEN"

# OpenClaw
openclaw mcp add chatmcp --url https://YOUR_DOMAIN/mcp --transport streamable-http --header 'Authorization=Bearer ${MCP_TOKEN}'

# Hermes Agent: say yes to authentication and paste the token
hermes mcp add chatmcp --url https://YOUR_DOMAIN/mcp
```

In Claude (web, desktop, mobile), add a custom connector with that address and put the header under its request headers.

Whoever has the token can read every conversation and write to your customers. To change it, edit `.env` and run `docker compose up -d`.

### Agents that can't send a header

ChatGPT doesn't accept a fixed token in a header. For agents like that, set `MCP_URL_SECRET` in `.env` (another `openssl rand -hex 32`) and use `https://YOUR_DOMAIN/mcp/<MCP_URL_SECRET>` with no authentication. It is off until you set it.

This is less safe: an address ends up in browser histories, screenshots and the logs of whatever stands in between. This server and the included Caddy keep it out of their logs; a proxy of your own may not. We haven't tried it with ChatGPT yet.

## Tools

| Tool | Does |
| --- | --- |
| `list_numbers` | Your numbers, and whether each is connected or why not |
| `list_conversations` | Recent chats, with unread count and whether a free-form reply is still allowed |
| `read_conversation` | The messages with one person, paged back in time |
| `search_messages` | Messages whose text or caption contains the words |
| `get_media` | A 15-minute link to a message's photo, video, audio or document |
| `get_message_status` | Whether a sent message was delivered or read, or why it failed |
| `send_message` | Text or a file, to a person who wrote within the last 24 hours |
| `send_template` | An approved template: to write first, or after the 24-hour window |
| `mark_read` | Marks a person's messages read (blue ticks) |
| `list_templates`, `get_template` | Your message templates, their review status and variables |
| `create_template` | Submits a template for Meta's review |
| `delete_template` | Deletes a template in every language |

Groups and calls are not available. Messages from people who hide their phone number behind a WhatsApp username are skipped for now, with a warning in the log.

## Self-hosted or hosted

| | This repository | [chatmcp.dev](https://chatmcp.dev) |
| --- | --- | --- |
| Price | Free, plus your server | From $19 a month |
| Phone number | A dedicated one, not active on WhatsApp | The one in your WhatsApp Business app, which keeps working |
| Meta app, token, webhook | You create and maintain them | Done for you |
| Past chats and contact names | Starts empty; names come from people's WhatsApp profiles | Imports your contacts and up to 6 months of chats |
| Messages you send from the phone | Not applicable: the number isn't in the app | Shown to the agent |
| Agent access | One token that can do everything | Sign-in per agent; you choose read, send, templates |
| Team, several businesses | No | Yes |
| Where the data is | On your server, until you delete it | On ours, in the EU |
| Updates and backups | Yours | Ours |
| Tools | The same 13 | The same 13 |

## What Meta charges

Meta bills you directly, at its own rates, in both versions: for templates and, since 1 October 2026, for free-form messages beyond the first 1,000 a month for each number; without a payment method, the ones beyond that aren't delivered. See [Meta's pricing page](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing).

## Your data

Conversations are stored in your Postgres and files in a Docker volume. Your agent's AI provider sees the chats it reads: Meta's terms restrict training AI models on them, so turn training off in your AI client. You answer to your customers for their data.

## Development

Node 22.18 or later runs the TypeScript sources directly, with no build step.

```sh
npm ci
npm run typecheck && npm run lint && npm test
TEST_DATABASE_URL=postgres://postgres@localhost:5432/chatmcp_test npm run test:db   # empties that database
```

## License

Copyright (C) 2026 Agilia S.r.l. Licensed under the [GNU Affero General Public License, version 3](LICENSE): if you offer a modified version to others over a network, you have to offer them its source too.

Not affiliated with, endorsed or sponsored by Meta or WhatsApp. WhatsApp is a trademark of its owner.
