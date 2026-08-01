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

  discord: {
    botToken: process.env.DISCORD_BOT_TOKEN || '',
    inviteUrl: process.env.DISCORD_BOT_INVITE_URL || '',
  },

  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY || '',
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
    priceId: process.env.STRIPE_PRICE_ID || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  },

  plan: {
    freeClipMonthlyCap: Number(process.env.FREE_CLIP_MONTHLY_CAP || 15),
  },

  databaseFile: process.env.DATABASE_FILE || './data/clipbot.db',
};
