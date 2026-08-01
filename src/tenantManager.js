import { SpikeDetector } from './spikeDetector.js';
import { connectTenantEventSub } from './twitch/eventsubManager.js';
import { createClipFor } from './twitch/clipCreator.js';
import { sendChatMessage } from './twitch/chatSender.js';
import { primeToken } from './twitch/tenantAuth.js';
import { getActiveUsers, getUsage, incrementUsage } from './db.js';
import { config } from './config.js';
import { DEFAULT_CHAT_TEMPLATE, renderTemplate } from './messageTemplates.js';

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

/**
 * Free tier only needs to post back into the streamer's own Twitch chat, so
 * monitoring starts as soon as they've logged in — it does NOT require a
 * Discord channel to be configured. Discord posting is a Pro-tier extra,
 * gated inside handleSpike below.
 */
export function startTenant(user) {
  if (runningTenants.has(user.id)) return; // already running

  primeToken(user);

  const detector = new SpikeDetector({
    sensitivityKey: user.sensitivity,
    onSpike: (info) => handleSpike(user.id, info),
  });

  const eventsub = connectTenantEventSub(user, {
    onReady: () => console.log(`[tenantManager] monitoring live for user ${user.id} (${user.twitch_login})`),
    onEvent: (subType, event) => {
      const kind = EVENT_KIND_BY_SUB_TYPE[subType];
      if (!kind) return;
      detector.record(kind);
      // Temporary debug line so we can see events actually arriving and how
      // close the detector is to firing — remove once spike detection is
      // confirmed working end to end.
      const snap = detector.getDebugSnapshot();
      console.log(
        `[tenantManager] event=${kind} user=${user.id} window=${snap.weightInWindow}/${snap.minRequired} velocity=${snap.velocity.toFixed(2)} baseline=${snap.baseline.toFixed(2)}`
      );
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

  let clip;
  try {
    clip = await createClipFor(user);
    incrementUsage(user.id);
  } catch (err) {
    console.error(`[tenantManager] failed to create clip for user ${user.id}:`, err.message);
    return;
  }

  // Free tier (and everyone above it): post the clip into the streamer's
  // own Twitch chat, as them.
  try {
    const chatMessage = renderTemplate(user.chat_message_template || DEFAULT_CHAT_TEMPLATE, { clipUrl: clip.url });
    await sendChatMessage(user, chatMessage);
  } catch (err) {
    console.error(`[tenantManager] failed to send Twitch chat message for user ${user.id}:`, err.message);
  }

  // Pro tier and above: also post to Discord, if they've configured a channel.
  if (isPro && user.discord_channel_id) {
    try {
      await discordBotRef.postClip(user.discord_channel_id, clip, {
        autoPost: !!user.auto_post,
        messageTemplate: user.discord_message_template,
      });
    } catch (err) {
      console.error(`[tenantManager] failed to post clip to Discord for user ${user.id}:`, err.message);
    }
  }
}
