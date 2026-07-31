import { SpikeDetector } from './spikeDetector.js';
import { connectTenantEventSub } from './twitch/eventsubManager.js';
import { createClipFor } from './twitch/clipCreator.js';
import { primeToken } from './twitch/tenantAuth.js';
import { getActiveUsers, getUsage, incrementUsage } from './db.js';
import { config } from './config.js';

const EVENT_KIND_BY_SUB_TYPE = {
  'channel.chat.message': 'message',
  'channel.cheer': 'cheer',
  'channel.subscribe': 'subscribe',
  'channel.raid': 'raid',
};

// userId -> { eventsub, detector }
const runningTenants = new Map();

let discordBotRef = null;

export function initTenantManager(discordBot) {
  discordBotRef = discordBot;
}

export function startAllActiveTenants() {
  const users = getActiveUsers();
  for (const user of users) startTenant(user);
  console.log(`[tenantManager] started ${users.length} active tenant(s)`);
}

export function startTenant(user) {
  if (runningTenants.has(user.id)) return; // already running
  if (!user.discord_channel_id) {
    console.log(`[tenantManager] skipping user ${user.id} (${user.twitch_login}) — no Discord channel configured yet`);
    return;
  }

  primeToken(user);

  const detector = new SpikeDetector({
    sensitivityKey: user.sensitivity,
    onSpike: (info) => handleSpike(user.id, info),
  });

  const eventsub = connectTenantEventSub(user, {
    onReady: () => console.log(`[tenantManager] monitoring live for user ${user.id} (${user.twitch_login})`),
    onEvent: (subType, event) => {
      const kind = EVENT_KIND_BY_SUB_TYPE[subType];
      if (kind) detector.record(kind);
    },
    onFatalError: (err) => {
      console.error(`[tenantManager] fatal EventSub error for user ${user.id}:`, err.message);
      stopTenant(user.id);
    },
  });

  runningTenants.set(user.id, { eventsub, detector, user });
}

export function stopTenant(userId) {
  const running = runningTenants.get(userId);
  if (!running) return;
  running.eventsub.stop();
  runningTenants.delete(userId);
  console.log(`[tenantManager] stopped monitoring for user ${userId}`);
}

/** Call after a user changes sensitivity/channel/plan in the dashboard. */
export function restartTenant(user) {
  stopTenant(user.id);
  startTenant(user);
}

async function handleSpike(userId, spikeInfo) {
  const running = runningTenants.get(userId);
  if (!running) return;
  const { user } = running;

  const isPro = user.plan_tier === 'pro';
  if (!isPro) {
    const used = getUsage(user.id);
    if (used >= config.plan.freeClipMonthlyCap) {
      console.log(`[tenantManager] user ${user.id} hit free tier cap (${used}/${config.plan.freeClipMonthlyCap}), skipping clip`);
      return;
    }
  }

  console.log(
    `[tenantManager] spike for user ${user.id}: velocity=${spikeInfo.velocity.toFixed(2)}/s baseline=${spikeInfo.baseline.toFixed(2)}/s`
  );

  try {
    const clip = await createClipFor(user);
    incrementUsage(user.id);
    await discordBotRef.postClip(user.discord_channel_id, clip, { autoPost: !!user.auto_post });
  } catch (err) {
    console.error(`[tenantManager] failed to create/post clip for user ${user.id}:`, err.message);
  }
}
