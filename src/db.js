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

  discord_channel_id TEXT,   -- legacy single-channel column, superseded by discord_channels table below

  plan_tier TEXT NOT NULL DEFAULT 'free',       -- 'free' | 'pro' | 'ultra'
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  stripe_status TEXT,                            -- mirrors Stripe subscription status

  sensitivity TEXT NOT NULL DEFAULT 'medium',    -- 'low' | 'medium' | 'high' (pro/ultra-adjustable)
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

CREATE TABLE IF NOT EXISTS discord_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  channel_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, channel_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS clips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  platform TEXT NOT NULL,        -- 'twitch' | 'youtube'
  url TEXT NOT NULL,
  title TEXT,
  thumbnail_url TEXT,
  content_type TEXT,             -- nullable until the streamer tags it — see contentTypes.js
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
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
addColumnIfMissing('users', 'discovery_opt_in', 'discovery_opt_in INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('users', 'sensitivity_mode', "sensitivity_mode TEXT NOT NULL DEFAULT 'preset'"); // 'preset' | 'custom'
addColumnIfMissing('users', 'custom_velocity_multiplier', 'custom_velocity_multiplier REAL');
addColumnIfMissing('users', 'custom_min_messages', 'custom_min_messages INTEGER');
addColumnIfMissing('users', 'custom_cooldown_seconds', 'custom_cooldown_seconds INTEGER');
addColumnIfMissing('users', 'youtube_channel_id', 'youtube_channel_id TEXT');
addColumnIfMissing('users', 'youtube_access_token', 'youtube_access_token TEXT');
addColumnIfMissing('users', 'youtube_refresh_token', 'youtube_refresh_token TEXT');
addColumnIfMissing('users', 'youtube_connected', 'youtube_connected INTEGER NOT NULL DEFAULT 0');

// One-time backfill: move any legacy single discord_channel_id values into
// the new discord_channels table, so multi-channel support doesn't silently
// drop channels people already configured before this feature existed.
(function migrateLegacyDiscordChannel() {
  const rows = db.prepare(`SELECT id, discord_channel_id FROM users WHERE discord_channel_id IS NOT NULL AND discord_channel_id != ''`).all();
  for (const row of rows) {
    db.prepare(`INSERT OR IGNORE INTO discord_channels (user_id, channel_id) VALUES (?, ?)`).run(row.id, row.discord_channel_id);
  }
  if (rows.length) console.log(`[db] migration: backfilled ${rows.length} legacy discord_channel_id value(s) into discord_channels`);
})();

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

// Split into one function per settings page (Twitch / Discord / Discovery)
// instead of one big update touching every column — the dashboard is now
// multiple pages, and a page should never be able to blank out settings
// that live on a different page and weren't in its submitted form.

export function updateTwitchSettings(
  id,
  { sensitivity, chatMessageTemplate, sensitivityMode, customVelocityMultiplier, customMinMessages, customCooldownSeconds }
) {
  db.prepare(
    `UPDATE users SET
       sensitivity = ?,
       chat_message_template = ?,
       sensitivity_mode = ?,
       custom_velocity_multiplier = ?,
       custom_min_messages = ?,
       custom_cooldown_seconds = ?,
       updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    sensitivity,
    chatMessageTemplate || null,
    sensitivityMode || 'preset',
    customVelocityMultiplier ?? null,
    customMinMessages ?? null,
    customCooldownSeconds ?? null,
    id
  );
}

export function updateDiscordSettings(id, { autoPost, discordMessageTemplate }) {
  db.prepare(
    `UPDATE users SET auto_post = ?, discord_message_template = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(autoPost ? 1 : 0, discordMessageTemplate || null, id);
}

export function updateDiscoverySettings(id, { discoveryOptIn }) {
  db.prepare(
    `UPDATE users SET discovery_opt_in = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(discoveryOptIn ? 1 : 0, id);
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

// --- YouTube linking -----------------------------------------------------

export function setYoutubeConnection(id, { channelId, accessToken, refreshToken }) {
  db.prepare(
    `UPDATE users SET youtube_channel_id = ?, youtube_access_token = ?, youtube_refresh_token = ?, youtube_connected = 1, updated_at = datetime('now') WHERE id = ?`
  ).run(channelId, accessToken, refreshToken, id);
}

export function clearYoutubeConnection(id) {
  db.prepare(
    `UPDATE users SET youtube_channel_id = NULL, youtube_access_token = NULL, youtube_refresh_token = NULL, youtube_connected = 0, updated_at = datetime('now') WHERE id = ?`
  ).run(id);
}

export function updateYoutubeTokens(id, { accessToken, refreshToken }) {
  db.prepare(
    `UPDATE users SET youtube_access_token = ?, youtube_refresh_token = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(accessToken, refreshToken, id);
}

// --- Discord channels (multi-channel support) -----------------------------

export function getDiscordChannels(userId) {
  return db.prepare('SELECT channel_id FROM discord_channels WHERE user_id = ? ORDER BY created_at ASC').all(userId).map((r) => r.channel_id);
}

/** Returns { ok: true } or { ok: false, reason: string } — enforces the per-tier limit. */
export function addDiscordChannel(userId, channelId, limit) {
  const current = getDiscordChannels(userId);
  if (current.includes(channelId)) return { ok: false, reason: 'That channel is already added.' };
  if (current.length >= limit) return { ok: false, reason: `Your plan allows up to ${limit} Discord channel(s).` };

  db.prepare('INSERT OR IGNORE INTO discord_channels (user_id, channel_id) VALUES (?, ?)').run(userId, channelId);
  return { ok: true };
}

export function removeDiscordChannel(userId, channelId) {
  db.prepare('DELETE FROM discord_channels WHERE user_id = ? AND channel_id = ?').run(userId, channelId);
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

// --- Clip history --------------------------------------------------------

export function recordClip(userId, { platform, url, title, thumbnailUrl }) {
  db.prepare(
    `INSERT INTO clips (user_id, platform, url, title, thumbnail_url) VALUES (?, ?, ?, ?, ?)`
  ).run(userId, platform, url, title || null, thumbnailUrl || null);
}

export function getRecentClips(userId, limit = 25) {
  return db.prepare('SELECT * FROM clips WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit);
}

/** Returns true if the update applied (i.e. the clip belongs to this user). */
export function setClipContentType(clipId, userId, contentType) {
  const result = db
    .prepare('UPDATE clips SET content_type = ? WHERE id = ? AND user_id = ?')
    .run(contentType || null, clipId, userId);
  return result.changes > 0;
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
