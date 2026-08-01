# GrowLive

Hosted, multi-tenant version of clip-bot. Streamers log in with Twitch,
invite one shared Discord bot to their server and point it at a channel,
and optionally pay for Pro via Stripe. You run this as a single server;
each active streamer gets their own EventSub connection and spike detector
under the hood, but they don't have to run or configure anything themselves.

## Why Stripe, and how this is wired

PayPal was the original plan, but it turned out not to be available for
this deployment: PayPal Subscriptions requires "Reference Transactions"
approval on your PayPal Business account (a manual support request, not
self-service), and PayPal-processed-through-Stripe is only available to
Stripe accounts based in the EU/UK/Switzerland/Norway — not Canada. So
billing runs on **Stripe Checkout + Billing** (cards) instead, which works
immediately with no approval process. You can add PayPal back later as an
additional payment method once/if PayPal approves Reference Transactions
on your account — the billing code is isolated to `src/billing/` and
`src/routes/billing.js` / `src/routes/webhooks.js`, so it doesn't ripple
through the rest of the app.

Setup needed in the Stripe dashboard first (Stripe doesn't let you create
these via API keys alone — they're account-level objects):

1. **A Product + a recurring Price.** In the
   [Stripe dashboard](https://dashboard.stripe.com), go to Product catalog
   → Add product, name it "GrowLive Pro", and add a recurring monthly
   Price (e.g. $7/mo). Copy the **Price ID** (looks like
   `price_XXXXXXXXXXXXXX`) into `STRIPE_PRICE_ID`.
2. **API keys.** Developers → API keys. Use the **Test mode** secret key
   while developing (`STRIPE_SECRET_KEY`) and its matching publishable key
   (`STRIPE_PUBLISHABLE_KEY`, not currently used server-side but kept for
   any future client-side Stripe.js work). Switch to live keys when you're
   ready to take real payments.
3. **A webhook.** Developers → Webhooks → Add endpoint:
   `{BASE_URL}/webhooks/stripe`, subscribed to at least:
   `checkout.session.completed`, `customer.subscription.updated`,
   `customer.subscription.deleted`. Copy the **Signing secret**
   (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`.

With those in `.env`, the flow is:

- Clicking "Upgrade to Pro" hits `GET /billing/subscribe`, which creates a
  Stripe Checkout session and redirects straight to Stripe's own hosted
  payment page — no custom form, no client-side JS to maintain.
- After payment, Stripe redirects back to `GET /billing/success`, which
  double-checks the session status and flips the user to `plan_tier =
  'pro'` for instant feedback.
- `POST /webhooks/stripe` is the ongoing source of truth — cancellations
  and failed renewal payments downgrade the user automatically, even if
  Stripe's redirect never completes (closed tab, network blip, etc). Every
  webhook is signature-verified against your `STRIPE_WEBHOOK_SECRET`
  before being trusted (`src/billing/stripe.js`), so no one can forge a
  "subscription active" POST to get Pro for free. Verifying the signature
  requires the *raw* request body, which is why `index.js` mounts
  `express.raw()` for that one route before the general JSON body parser.

Test everything with Stripe's **Test mode** first — use their test card
`4242 4242 4242 4242`, any future expiry, any CVC — before switching
`STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` to live values.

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
│   ├── clipCreator.js     Create Clip API + polling, per-tenant
│   └── chatSender.js      posts the clip into the streamer's own Twitch chat (Free tier)
├── discord/
│   └── discordBot.js      one shared bot login, posts into any tenant's channel
├── billing/
│   └── stripe.js          Stripe client: Checkout sessions, subscription lookup, webhook verification
├── routes/
│   ├── auth.js            /auth/twitch, /auth/twitch/callback, /logout
│   ├── dashboard.js        /dashboard, /settings
│   ├── billing.js          /billing/subscribe, /billing/success, /billing/cancel
│   └── webhooks.js         /webhooks/stripe
└── views/                 landing.ejs, dashboard.ejs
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
- **Stripe**: see setup steps above.
- **SESSION_SECRET**: any long random string.

```bash
npm start
```

Visit `BASE_URL` (default `http://localhost:3000`) and log in with Twitch —
monitoring starts immediately (Free tier posts into your own Twitch chat).
Invite the Discord bot and paste a channel ID on the dashboard once you're
on Pro, to also get clips posted to Discord.

## Deploying for real

- This ships with SQLite (`better-sqlite3`) so you can launch with zero
  external infra. It's fine for dozens to low hundreds of concurrent
  tenants on a single small VM/box. If you outgrow it, swap `src/db.js`
  for Postgres — the query surface is small and isolated to that one file.
- `BASE_URL` must be your real public HTTPS URL in production (Twitch and
  Stripe both require HTTPS redirect/webhook URLs).
- Twitch access/refresh tokens are stored in plaintext in SQLite right now.
  Before handling real customers' tokens, encrypt them at rest (e.g. with
  `node:crypto` AES-GCM and a key from your secrets manager) — this is
  flagged here rather than done silently since it changes the DB schema.
- Run this as a long-lived process (systemd, Docker, a small always-on
  host) rather than serverless — it holds persistent EventSub WebSocket
  connections per active tenant plus one long-lived Discord connection.

## Free vs Pro vs Ultra (enforced server-side)

Tiers stack — each one includes everything the tier below it does.

- **Free**: on a spike, GrowLive creates a Twitch clip and posts it into the
  streamer's own Twitch chat (`src/twitch/chatSender.js`, requires the
  `user:write:chat` scope). Sensitivity locked to Medium, capped at
  `FREE_CLIP_MONTHLY_CAP` clips/month (default 15). No Discord involved —
  this stays entirely on Twitch, monitoring starts as soon as they log in.
- **Pro**: everything Free does, plus that same clip also posts to a
  configured Discord channel (auto-post or mod-approval-gated, their
  choice), unlimited clips, adjustable sensitivity (Low/Medium/High).
- **Ultra** (not yet built): the plan is monitoring Twitch and YouTube
  simultaneously for streamers who multistream, posting whichever
  platform's chat actually spikes into both its native chat and Discord.
  YouTube support doesn't exist yet — see the "What's not built yet"
  section below before starting that work, there are real platform API
  limitations to plan around.

## What's not built yet

- **Ultra / YouTube support**: YouTube has no public API for
  programmatically creating a clip from a live stream the way Twitch's
  Create Clip API does. The realistic first version is a timestamped deep
  link into the broadcast (`youtube.com/watch?v=ID&t=123s`) rather than a
  real trimmed clip file — an actual trimmed YouTube clip would require
  capturing and re-encoding the live stream yourself, real video
  infrastructure that doesn't exist in this codebase.
- **`plan_tier`** in the DB is currently just `'free' | 'pro'` — adding
  `'ultra'` will need a matching db.js/tenantManager.js update once that
  tier is scoped.
- Clip retention policies and per-tier caps beyond the free monthly cap
  aren't implemented.

## Known fixes carried over from the self-hosted version

- EventSub reconnect race: the "this close was expected" flag is set
  directly on the socket object being closed, not a closure variable.
- Discord embed footer: `.setFooter()` is only called with non-empty text.
