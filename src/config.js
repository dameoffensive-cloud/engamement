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
    // user:read:email is just to give them a friendly account identifier.
    scopes: ['clips:edit', 'user:read:email'],
  },

  discord: {
    botToken: process.env.DISCORD_BOT_TOKEN || '',
    inviteUrl: process.env.DISCORD_BOT_INVITE_URL || '',
  },

  paypal: {
    env: process.env.PAYPAL_ENV || 'sandbox',
    clientId: process.env.PAYPAL_CLIENT_ID || '',
    clientSecret: process.env.PAYPAL_CLIENT_SECRET || '',
    planId: process.env.PAYPAL_PLAN_ID || '',
    webhookId: process.env.PAYPAL_WEBHOOK_ID || '',
    get apiBase() {
      return this.env === 'live'
        ? 'https://api-m.paypal.com'
        : 'https://api-m.sandbox.paypal.com';
    },
  },

  plan: {
    freeClipMonthlyCap: Number(process.env.FREE_CLIP_MONTHLY_CAP || 15),
  },

  databaseFile: process.env.DATABASE_FILE || './data/clipbot.db',
};
