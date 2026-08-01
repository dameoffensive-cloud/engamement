import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

export const config = {
  baseUrl: process.env.BASE_URL || 'http://localhost:3000',
  port: Number(process.env.PORT || 3000),
  sessionSecret: process.env.SESSION_SECRET || 'dev-only-insecure-secret',

  twitch: {
    clientId: required('TWITCH_CLIENT_ID'),
    clientSecret: required('TWITCH_CLIENT_SECRET'),
    redirectUri: `${process.env.BASE_URL || 'http://localhost:3000'}/auth/twitch/callback`,
    // clips:edit lets us create clips on the user's behalf.
    // user:write:chat lets us post the "chat's popping off, here's the clip"
    // message into their own Twitch chat as them (Free tier feature).
    // user:read:chat, channel:read:subscriptions, and bits:read are needed
    // to RECEIVE the channel.chat.message / channel.subscribe / channel.cheer
    // EventSub events in the first place — without these the subscriptions
    // are created successfully but Twitch rejects them with 403 "subscription
    // missing proper authorization".
    // user:read:email is just to give them a friendly account identifier.
    scopes: [
      'clips:edit',
      'user:write:chat',
      'user:read:chat',
      'channel:read:subscriptions',
      'bits:read',
      'user:read:email',
    ],
  },

  // Google/YouTube — only used for Ultra tier's multistream monitoring.
  // Separate OAuth app from Twitch; created in Google Cloud Console.
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: `${process.env.BASE_URL || 'http://localhost:3000'}/auth/youtube/callback`,
    // youtube.readonly: check for an active broadcast, read live chat.
    // youtube.force-ssl: required scope to POST messages into a live chat.
    scopes: [
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/youtube.force-ssl',
    ],
  },

  discord: {
    botToken: process.env.DISCORD_BOT_TOKEN || '',
    inviteUrl: process.env.DISCORD_BOT_INVITE_URL || '',
  },

  // A Discord server/channel GrowLive itself runs. Streamers can opt in
  // (any tier) to have their clips cross-posted here too, alongside their
  // own channel — visibility for smaller streamers, discovery/marketing
  // value for GrowLive.
  discovery: {
    channelId: process.env.GROWLIVE_DISCOVERY_CHANNEL_ID || '',
  },

  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    proPriceId: process.env.STRIPE_PRO_PRICE_ID || '',
    ultraPriceId: process.env.STRIPE_ULTRA_PRICE_ID || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  },

  plan: {
    freeClipMonthlyCap: Number(process.env.FREE_CLIP_MONTHLY_CAP || 15),
    // Custom Discord channels a streamer can configure themselves, on top
    // of the free Discovery channel opt-in (which doesn't count against
    // this — that's not a channel they manage).
    discordChannelLimits: { free: 0, pro: 2, ultra: Infinity },
    prices: { pro: '$2.99/mo', ultra: '$5.99/mo' },
  },

  databaseFile: process.env.DATABASE_FILE || './data/clipbot.db',
};
