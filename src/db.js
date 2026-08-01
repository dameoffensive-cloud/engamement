import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';

fs.mkdirSync(path.dirname(config.databaseFile), { recursive: true });
export const db = new Database(config.databaseFile);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  twitch_user_id TEXT UNIQUE NOT NULL,
  twitch_login TEXT NOT NULL,
  twitch_access_token TEXT NOT NULL,
  twitch_refresh_token TEXT NOT NULL,

  discord_channel_id TEXT,

  plan_tier TEXT NOT NULL DEFAULT 'free',       -- 'free' | 'pro'
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  stripe_status TEXT,                            -- mirrors Stripe subscription status

  sensitivity TEXT NOT NULL DEFAULT 'medium',    -- 'low' | 'medium' | 'high' (pro-adjustable)
  auto_post INTEGER NOT NULL DEFAULT 1,          -- 1 = post immediately, 0 = mod approval required

  active INTEGER NOT NULL DEFAULT 1,             -- whether tenantManager should run this streamer
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS clip_usage (
  user_id INTEGER NOT NULL,
  month_key TEXT NOT NULL,   -- 'YYYY-MM'
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, month_key),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS stripe_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT UNIQUE,
  event_type TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  raw_payload TEXT
);
`);

// --- Migrations ----------------------------------------------------------
// CREATE TABLE IF NOT EXISTS above only applies to a brand-new database —
// it's a no-op against a users table that already exists (which is now the
// normal case, since we have a persistent Disk). Any column added after
// initial launch needs an explicit ALTER TABLE here, guarded so it's safe
// to run on every boot.
function addColumnIfMissing(table, columnName, columnDef) {
  const existingColumns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!existingColumns.includes(columnName)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDef}`);
    console.log(`[db] migration: added ${table}.${columnName}`);
  }
}

addColumnIfMissing('users', 'chat_message_template', 'chat_message_template TEXT');
addColumnIfMissing('users', 'discord_message_template', 'discord_message_template TEXT');

// --- Users -----------------------------------------------------------

export function upsertUserFromTwitch({ twitchUserId, twitchLogin, accessToken, refreshToken }) {
  const existing = db.prepare('SELECT * FROM users WHERE twitch_user_id = ?').get(twitchUserId);

  if (existing) {
    db.prepare(
      `UPDATE users SET twitch_login = ?, twitch_access_token = ?, twitch_refresh_token = ?, updated_at = datetime('now')
       WHERE twitch_user_id = ?`
    ).run(twitchLogin, accessToken, refreshToken, twitchUserId);
    return db.prepare('SELECT * FROM users WHERE twitch_user_id = ?').get(twitchUserId);
  }

  db.prepare(
    `INSERT INTO users (twitch_user_id, twitch_login, twitch_access_token, twitch_refresh_token)
     VALUES (?, ?, ?, ?)`
  ).run(twitchUserId, twitchLogin, accessToken, refreshToken);

  return db.prepare('SELECT * FROM users WHERE twitch_user_id = ?').get(twitchUserId);
}

export function getUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

export function getActiveUsers() {
  return db.prepare('SELECT * FROM users WHERE active = 1').all();
}

export function updateUserTokens(id, { accessToken, refreshToken }) {
  db.prepare(
    `UPDATE users SET twitch_access_token = ?, twitch_refresh_token = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(accessToken, refreshToken, id);
}

export function updateUserSettings(id, { discordChannelId, sensitivity, autoPost, chatMessageTemplate, discordMessageTemplate }) {
  db.prepare(
    `UPDATE users SET discord_channel_id = ?, sensitivity = ?, auto_post = ?, chat_message_template = ?, discord_message_template = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(discordChannelId, sensitivity, autoPost ? 1 : 0, chatMessageTemplate || null, discordMessageTemplate || null, id);
}

export function setUserPlan(id, { planTier, stripeCustomerId, stripeSubscriptionId, stripeStatus }) {
  db.prepare(
    `UPDATE users SET plan_tier = ?, stripe_customer_id = ?, stripe_subscription_id = ?, stripe_status = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(planTier, stripeCustomerId, stripeSubscriptionId, stripeStatus, id);
}

export function getUserByStripeSubscriptionId(subscriptionId) {
  return db.prepare('SELECT * FROM users WHERE stripe_subscription_id = ?').get(subscriptionId);
}

export function getUserByStripeCustomerId(customerId) {
  return db.prepare('SELECT * FROM users WHERE stripe_customer_id = ?').get(customerId);
}

// --- Clip usage --------------------------------------------------------

function monthKey(date = new Date()) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function getUsage(userId) {
  const key = monthKey();
  const row = db.prepare('SELECT count FROM clip_usage WHERE user_id = ? AND month_key = ?').get(userId, key);
  return row?.count || 0;
}

export function incrementUsage(userId) {
  const key = monthKey();
  db.prepare(
    `INSERT INTO clip_usage (user_id, month_key, count) VALUES (?, ?, 1)
     ON CONFLICT(user_id, month_key) DO UPDATE SET count = count + 1`
  ).run(userId, key);
}

// --- Stripe event idempotency -------------------------------------------

export function hasProcessedStripeEvent(eventId) {
  return !!db.prepare('SELECT 1 FROM stripe_events WHERE event_id = ?').get(eventId);
}

export function recordStripeEvent(eventId, eventType, rawPayload) {
  db.prepare(
    'INSERT OR IGNORE INTO stripe_events (event_id, event_type, raw_payload) VALUES (?, ?, ?)'
  ).run(eventId, eventType, JSON.stringify(rawPayload));
}
