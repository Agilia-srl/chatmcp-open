# Installing chatmcp: instructions for an agent

You are installing this server for its owner, who is a person. Follow the steps in order. After each one run its check and go on only if you get the expected result. If a check fails, read "When something goes wrong" before trying anything else.

## Rules

**Only the owner does these.** Stop, say exactly what to do, and wait:

- logging in to Meta, and any code Meta sends by SMS, call or email;
- choosing and typing the 6-digit PIN of the number;
- entering a payment method;
- accepting Meta's terms, and publishing the Meta app;
- providing the privacy policy and data deletion pages. Meta asks for their addresses. They are legal texts about the owner's business: don't write them.

**Never do these:**

- print, repeat or ask for a secret in the chat. Every value under "Made up here" and "From Meta" in `.env` is one, except the two ids, and so is `MCP_URL_SECRET`. The owner writes Meta's secrets into `.env` in an editor. Don't run `cat .env` or `docker compose config`: both show them;
- commit `.env`, or copy it off the machine;
- open Postgres or port 3000 to the internet;
- run `docker compose down -v` or delete a volume: that erases every conversation;
- send a WhatsApp message to anyone but the owner while testing.

## 1. Check the requirements

- A Linux server that is always on, with a public IP and ports 80 and 443 open.
- Docker with Compose v2, `git` and `openssl`.
- A domain or subdomain whose DNS record points to the server.
- A phone number that can receive an SMS or a call and is **not** active on WhatsApp. To use a number that is on WhatsApp now, its owner has to delete that WhatsApp account first, chats included. If they want to keep it in the WhatsApp Business app, stop here: this server can't do that, [chatmcp.dev](https://chatmcp.dev) can.
- The addresses of the owner's privacy policy and data deletion pages, for step 8.

```sh
docker compose version && git --version && openssl version
getent hosts whatsapp.example.com    # the owner's domain
```

Expected: three versions, then the server's public IP.

## 2. Get the code and make up the secrets

```sh
git clone https://github.com/Agilia-srl/chatmcp-open.git && cd chatmcp-open
cp .env.example .env && chmod 600 .env
for name in POSTGRES_PASSWORD MCP_TOKEN META_VERIFY_TOKEN; do
  sed -i "s|^$name=\$|$name=$(openssl rand -hex 32)|" .env
done
```

Set `DOMAIN` in `.env`. If the server already has a reverse proxy, also set `COMPOSE_PROFILES=` (empty) and see "Your own reverse proxy" below.

Check, without showing the values:

```sh
awk -F= '/^[A-Z]/ {print $1, ($2 == "" ? "empty" : "set")}' .env
```

Expected: `DOMAIN`, `POSTGRES_PASSWORD`, `MCP_TOKEN` and `META_VERIFY_TOKEN` are `set`.

## 3. The Meta app (owner)

Meta changes its screens often: if a name differs, look for the closest one.

1. Register as a developer on [developers.facebook.com](https://developers.facebook.com).
2. My Apps > Create app > **Connect with customers through WhatsApp**. Choose or create the business portfolio.
3. Use cases > Customize > **API Setup**: connect or create the WhatsApp Business account.
4. Add the real number, there or in WhatsApp Manager > Phone numbers: display name, then the code by SMS or call.
5. Write the two ids in `.env`:
   - `META_PHONE_NUMBER_IDS`: the **Phone number ID**. It isn't the phone number.
   - `META_WABA_ID`: the **WhatsApp Business Account ID**, which Meta also calls Messaging account ID.
6. App settings > Basic: copy the **App secret** into `META_APP_SECRET`.

Check:

```sh
grep -E '^META_(WABA_ID|PHONE_NUMBER_IDS)=' .env
```

Expected: two ids, digits only, different from the phone number.

## 4. The access token (owner)

1. Business settings > Users > **System users**: create one with the **Admin** role.
2. Assign it, with full control, the app, the WhatsApp account and, if it is listed separately, the messaging account.
3. **Generate token** for the app, with the permissions `whatsapp_business_messaging` and `whatsapp_business_management`.
4. Look at the expiration choices on that screen. If there is one that never expires, take it. Otherwise write down the date: the server stops sending that day, until the token is replaced.
5. Put the token in `META_ACCESS_TOKEN`.

Check with the `awk` command of step 2. Expected: every variable is `set`, except `MCP_URL_SECRET` (and `COMPOSE_PROFILES` with your own proxy).

## 5. Register the number (owner)

Adding a number doesn't put it on the Cloud API: this does, once. The owner runs it in a terminal and types the PIN. If the number already has two-step verification it is that PIN, otherwise it becomes the new one.

```sh
docker compose build
docker compose run --rm --no-deps app node src/register.ts
```

Expected: `Registered <id>`. Meta allows 10 attempts in 72 hours: if it is refused, read the reason before trying again.

## 6. Start the server

```sh
docker compose up -d --wait
. ./.env
curl -sS "https://$DOMAIN/health"
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "https://$DOMAIN/mcp"
```

Expected: `{"ok":true}`, then `401`. Database migrations run by themselves at every start.

At start the server also checks each number with Meta and subscribes the app to the account's webhooks. Ask it how that went, which also proves the token works:

```sh
. ./.env
curl -sS "https://$DOMAIN/mcp" -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_numbers","arguments":{}}}'
```

Expected: the number with `CONNECTED`. If it says `DISCONNECTED`, `disconnectReason` holds Meta's own words.

## 7. The webhook (owner)

Use cases > Customize > **Configuration**:

- Callback URL: `https://DOMAIN/webhook`
- Verify token: the value of `META_VERIFY_TOKEN`, which the owner reads in `.env`.
- After saving, subscribe to the fields `messages` and `account_update`.

Check:

```sh
docker compose logs app | grep 'handshake accepted'
```

Expected: at least one line.

## 8. Publish the app (owner)

While the app is in development mode, messages from real people may not arrive. App settings ask for an icon, the privacy policy URL, the data deletion URL and, in the EU, a data protection contact. Then **Publish > Go live**.

Using the owner's own numbers needs no App Review. Without business verification Meta limits how many people can be written to first: 250 in 24 hours.

## 9. Payment method (owner)

Add one to the WhatsApp account in WhatsApp Manager. Without it, templates and free-form messages beyond the monthly free ones aren't delivered. See "What Meta charges" in the README.

## 10. Try it

1. The owner writes to the number from another phone.
2. Connect the owner's agent: the commands are in the README, under "Connect your agent". Have the owner paste the token, or take it from `.env` inside a command without printing it:

   ```sh
   ( . ./.env; claude mcp add --transport http chatmcp "https://$DOMAIN/mcp" --header "Authorization: Bearer $MCP_TOKEN" )
   ```

3. From the agent call `list_conversations`, then answer the owner with `send_message`.

Expected: the message is listed with `canReplyFreely: true`, and the answer arrives on the phone. Then `get_message_status` says `delivered` or `read`.

## Your own reverse proxy

With `COMPOSE_PROFILES=` empty, Caddy doesn't start and ports 80 and 443 stay free. Send the whole domain over HTTPS, with a certificate that isn't self-signed, to:

- `127.0.0.1:3000`, if the proxy runs on the machine;
- `app:3000` on the network `chatmcp_default`, if the proxy runs in Docker.

It has to accept bodies up to 5 MB, and not buffer responses. If you set `MCP_URL_SECRET`, keep addresses out of its logs.

## Looking after it

- **Update**: `git pull && docker compose up -d --build --wait`
- **Back up the database**: `docker compose exec -T postgres pg_dump -U chatmcp chatmcp | gzip > chatmcp-$(date +%F).sql.gz`. The files people sent are in the volume `chatmcp_media`.
- **Change a value in `.env`**: `docker compose up -d` applies it. The exception is `POSTGRES_PASSWORD`, which Postgres reads only the first time.

## When something goes wrong

Start from the logs. They never contain secrets or the text of messages:

```sh
docker compose ps -a
docker compose logs --tail 100 app
```

| What you see | What to do |
| --- | --- |
| `chatmcp can't start. Fix these in .env` | The lines below it name each variable to fix. |
| `https://DOMAIN` doesn't answer, or its certificate is invalid | `docker compose logs caddy`. Usually the DNS record doesn't point here yet, or ports 80 and 443 are closed. |
| Meta can't validate the callback URL | The log says `handshake refused` when the verify token differs from `META_VERIFY_TOKEN`. No line at all means Meta didn't reach the server. |
| `wrong signature, check META_APP_SECRET` | The app secret in `.env` belongs to another app, or was reset. Copy it again. |
| Webhooks work from Meta's test button, but real messages don't arrive | The app isn't published (step 8), or the `messages` field isn't subscribed (step 7). |
| `for a number not in META_PHONE_NUMBER_IDS` | The id in `.env` is wrong, or the account has another number: add its id, separated by a comma. |
| `WhatsApp refused it`, about the access token | It expired or was revoked. Make a new one (step 4) and run `docker compose up -d`. |
| `DISCONNECTED` | `disconnectReason` says why. The server tries again every 5 minutes. |
| Sending says the number isn't registered | Step 5. |
| `Free-form messages are allowed only within 24 hours` | Not a fault: it is Meta's rule. Use `send_template`. |
