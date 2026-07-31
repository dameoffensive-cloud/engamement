# clip-bot-saas

Hosted, multi-tenant version of clip-bot. Streamers log in with Twitch,
invite one shared Discord bot to their server and point it at a channel,
and optionally pay for Pro via PayPal. You run this as a single server;
each active streamer gets their own EventSub connection and spike detector
under the hood, but they don't have to run or configure anything themselves.

## Why PayPal, and how this is wired

You asked for PayPal specifically since it settles to your account fast.
This uses **PayPal Subscriptions** (recurring billing), which needs two
pieces of setup in the PayPal dashboard before the code will work — PayPal
doesn't let you create these programmatically with just API keys, they're
account-level objects:

1. **A Product + a Plan.** Log into
   [developer.paypal.com/dashboard](https://developer.paypal.com/dashboard),
   go to your app, and under Subscriptions create a Product ("ClipBot Pro")
   and a monthly billing Plan on it (e.g. $7/mo). Copy the **Plan ID**
   (looks like `P-XXXXXXXXXXXXXXXXXXXX`) into `PAYPAL_PLAN_ID`.
2. **A webhook.** Under your app's Webhooks settings, add
   `{BASE_URL}/webhooks/paypal` as the endpoint and subscribe to at least:
   `BILLING.SUBSCRIPTION.ACTIVATED`, `BILLING.SUBSCRIPTION.CANCELLED`,
   `BILLING.SUBSCRIPTION.EXPIRED`, `BILLING.SUBSCRIPTION.SUSPENDED`,
   `PAYMENT.SALE.DENIED`. Copy the generated **Webhook ID** into
   `PAYPAL_WEBHOOK_ID`.

With those two IDs in `.env`, the flow is:

- Dashboard shows a PayPal Subscribe button (`src/views/subscribe.ejs`),
  rendered via PayPal's JS SDK using `PAYPAL_PLAN_ID`.
- User approves the subscription in the PayPal popup. The frontend sends
  the resulting `subscriptionID` to `POST /billing/confirm`.
- The server looks that subscription up directly on PayPal's API (never
  trusts the client) and only flips the user to `plan_tier = 'pro'` if
  PayPal reports it as `ACTIVE`.
- The `/webhooks/paypal` endpoint is the ongoing source of truth —
  cancellations, expirations, and failed payments downgrade the user
  automatically, even if they cancel directly through PayPal instead of
  your dashboard. Every webhook is signature-verified against PayPal
  before being trusted (`src/billing/paypal.js`), so no one can forge a
  "subscription activated" POST to get Pro for free.

Test all of this against `PAYPAL_ENV=sandbox` first with a PayPal sandbox
buyer account before flipping to `PAYPAL_ENV=live`.

## Architecture

```
src/
├── config.js            env loading/validation
├── db.js                SQLite schema + query helpers (users, usage, webhook log)
├── spikeDetector.js      same chat-velocity spike logic as the self-hosted bot
├── tenantManager.js      starts/stops one EventSub + detector per active streamer
├── twitch/
│   ├── oauth.js          Twitch login (Authorization Code flow)
│   ├── tenantAuth.js      per-user token cache + refresh-on-401
│   ├── eventsubManager.js multi-tenant EventSub WebSocket client
│   └── clipCreator.js     Create Clip API + polling, per-tenant
├── discord/
│   └── discordBot.js      one shared bot login, posts into any tenant's channel
├── billing/
│   └── paypal.js          PayPal REST client: subscription lookup, webhook verification
├── routes/
│   ├── auth.js            /auth/twitch, /auth/twitch/callback, /logout
│   ├── dashboard.js        /dashboard, /settings
│   ├── billing.js          /billing/subscribe, /billing/confirm, /billing/cancel
│   └── webhooks.js         /webhooks/paypal
└── views/                 landing.ejs, dashboard.ejs, subscribe.ejs
```

## Setup

```bash
npm install
cp .env.example .env
```

Fill in `.env`:

- **Twitch**: create an app at https://dev.twitch.tv/console/apps with
  redirect URI `{BASE_URL}/auth/twitch/callback`. Paste client id/secret.
- **Discord**: create a bot at https://discord.com/developers/applications,
  copy its token into `DISCORD_BOT_TOKEN`. Generate an OAuth2 invite URL
  (scope `bot`, permissions: Send Messages, Embed Links, Add Reactions) and
  paste it into `DISCORD_BOT_INVITE_URL` — this is shown to streamers on
  their dashboard so they can add the bot themselves.
- **PayPal**: see setup steps above.
- **SESSION_SECRET**: any long random string.

```bash
npm start
```

Visit `BASE_URL` (default `http://localhost:3000`), log in with Twitch,
invite the Discord bot, paste the channel ID, and you're monitoring.

## Deploying for real

- This ships with SQLite (`better-sqlite3`) so you can launch with zero
  external infra. It's fine for dozens to low hundreds of concurrent
  tenants on a single small VM/box. If you outgrow it, swap `src/db.js`
  for Postgres — the query surface is small and isolated to that one file.
- `BASE_URL` must be your real public HTTPS URL in production (Twitch and
  PayPal both require HTTPS redirect/webhook URLs).
- Twitch access/refresh tokens are stored in plaintext in SQLite right now.
  Before handling real customers' tokens, encrypt them at rest (e.g. with
  `node:crypto` AES-GCM and a key from your secrets manager) — this is
  flagged here rather than done silently since it changes the DB schema.
- Run this as a long-lived process (systemd, Docker, a small always-on
  host) rather than serverless — it holds persistent EventSub WebSocket
  connections per active tenant plus one long-lived Discord connection.

## Free vs Pro (enforced server-side)

- **Free**: sensitivity locked to Medium, capped at `FREE_CLIP_MONTHLY_CAP`
  clips/month (default 15), Discord auto-post or mod-approval toggle still
  available.
- **Pro**: unlimited clips, adjustable sensitivity (Low/Medium/High),
  same Discord posting options. Clip retention and multi-platform
  auto-post (mentioned in the original product plan) aren't built yet —
  add them as additional `plan.isPro` gates once scoped.

## Known fixes carried over from the self-hosted version

- EventSub reconnect race: the "this close was expected" flag is set
  directly on the socket object being closed, not a closure variable.
- Discord embed footer: `.setFooter()` is only called with non-empty text.
