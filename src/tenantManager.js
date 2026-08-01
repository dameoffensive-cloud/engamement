import { SpikeDetector } from './spikeDetector.js';
import { connectTenantEventSub } from './twitch/eventsubManager.js';
import { createClipFor } from './twitch/clipCreator.js';
import { sendChatMessage } from './twitch/chatSender.js';
import { primeToken } from './twitch/tenantAuth.js';
import { startYoutubeMonitor, stopYoutubeMonitor } from './youtube/liveMonitor.js';
import { getActiveUsers, getUsage, incrementUsage, getDiscordChannels, recordClip } from './db.js';
import { config } from './config.js';
import { DEFAULT_CHAT_TEMPLATE, renderTemplate } from './messageTemplates.js';

const EVENT_KIND_BY_SUB_TYPE = {
  'channel.chat.message': 'message',
  'channel.cheer': 'cheer',
  'channel.subscribe': 'subscribe',
  'channel.raid': 'raid',
};

// A spike on either platform (Twitch or, for Ultra, YouTube) shares this
// cooldown so a near-simultaneous spike on both doesn't fire two clips and
// double-post everywhere within the same few seconds.
const CROSS_PLATFORM_COOLDOWN_MS = 60 * 1000;

// userId -> { eventsub, detector, user, lastHandledAt, youtubeRunning }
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

export function isProOrAbove(user) {
  return user.plan_tier === 'pro' || user.plan_tier === 'ultra';
}

export function isUltra(user) {
  return user.plan_tier === 'ultra';
}

/**
 * Free tier only needs to post back into the streamer's own Twitch chat, so
 * monitoring starts as soon as they've logged in — it does NOT require a
 * Discord channel to be configured. Discord posting is a Pro-tier extra,
 * gated inside handleSpike below. Ultra additionally starts YouTube
 * monitoring if they've linked a YouTube account.
 */
export function startTenant(user) {
  if (runningTenants.has(user.id)) return; // already running

  primeToken(user);

  const detector = new SpikeDetector({
    sensitivityKey: user.sensitivity,
    onSpike: (info) => handleSpike(user.id, 'twitch', info),
  });
  applyCustomSensitivityIfSet(detector, user);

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

  const tenant = { eventsub, detector, user, lastHandledAt: 0, youtubeRunning: false };
  runningTenants.set(user.id, tenant);

  if (isUltra(user) && user.youtube_connected) {
    startYoutubeMonitor(user, {
      sensitivityKey: user.sensitivity,
      onSpike: (info) => handleSpike(user.id, 'youtube', info),
    });
    tenant.youtubeRunning = true;
  }
}

function applyCustomSensitivityIfSet(detector, user) {
  if (user.sensitivity_mode !== 'custom') return;
  if (user.custom_velocity_multiplier == null || user.custom_min_messages == null || user.custom_cooldown_seconds == null) return;

  detector.preset = {
    velocityMultiplier: user.custom_velocity_multiplier,
    minMessagesInWindow: user.custom_min_messages,
    cooldownMs: user.custom_cooldown_seconds * 1000,
  };
}

export function stopTenant(userId) {
  const running = runningTenants.get(userId);
  if (!running) return;
  running.eventsub.stop();
  if (running.youtubeRunning) stopYoutubeMonitor(userId);
  runningTenants.delete(userId);
  console.log(`[tenantManager] stopped monitoring for user ${userId}`);
}

/** Call after a user changes sensitivity/channel/plan in the dashboard. */
export function restartTenant(user) {
  stopTenant(user.id);
  startTenant(user);
}

async function handleSpike(userId, platform, spikeInfo) {
  const running = runningTenants.get(userId);
  if (!running) return;
  const { user } = running;

  const now = Date.now();
  if (now - running.lastHandledAt < CROSS_PLATFORM_COOLDOWN_MS) {
    console.log(`[tenantManager] user ${user.id} spike on ${platform} ignored — still in cross-platform cooldown`);
    return;
  }

  const isPro = isProOrAbove(user);
  if (!isPro) {
    const used = getUsage(user.id);
    if (used >= config.plan.freeClipMonthlyCap) {
      console.log(`[tenantManager] user ${user.id} hit free tier cap (${used}/${config.plan.freeClipMonthlyCap}), skipping clip`);
      return;
    }
  }

  console.log(
    `[tenantManager] spike for user ${user.id} on ${platform}: velocity=${spikeInfo.velocity.toFixed(2)}/s baseline=${spikeInfo.baseline.toFixed(2)}/s`
  );

  let result; // { url, title?, thumbnailUrl? } — a real clip (Twitch) or a timestamp link (YouTube)
  try {
    if (platform === 'twitch') {
      result = await createClipFor(user);
    } else {
      // YouTube path is populated by startYoutubeMonitor's onSpike handler,
      // which already builds the timestamp-link object before calling us —
      // see youtube/liveMonitor.js. spikeInfo carries it through.
      result = spikeInfo.result;
    }
    if (!result) throw new Error('no clip/timestamp result produced');
    if (!isPro || platform === 'twitch') incrementUsage(user.id); // usage cap is Twitch-clip-based; YouTube timestamps are free-ish to produce
    recordClip(user.id, { platform, url: result.url, title: result.title, thumbnailUrl: result.thumbnailUrl });
    running.lastHandledAt = now;
  } catch (err) {
    console.error(`[tenantManager] failed to create clip/timestamp for user ${user.id} on ${platform}:`, err.message);
    return;
  }

  // Post into the native chat of whichever platform spiked.
  try {
    const template = user.chat_message_template || DEFAULT_CHAT_TEMPLATE;
    const message = renderTemplate(template, { clipUrl: result.url });
    if (platform === 'twitch') {
      await sendChatMessage(user, message);
    } else {
      await spikeInfo.postToYoutubeChat(message);
    }
  } catch (err) {
    console.error(`[tenantManager] failed to send native chat message for user ${user.id} on ${platform}:`, err.message);
  }

  // Pro tier and above: also post to Discord — the streamer's own
  // configured channels, plus the GrowLive Discovery channel if they've
  // opted in (Discovery is available on any tier, not just Pro+).
  const discordChannels = [];
  if (isPro) discordChannels.push(...getDiscordChannels(user.id));
  if (user.discovery_opt_in && config.discovery.channelId) discordChannels.push(config.discovery.channelId);

  if (discordChannels.length) {
    try {
      await discordBotRef.postClipToChannels(discordChannels, result, {
        autoPost: !!user.auto_post,
        messageTemplate: user.discord_message_template,
      });
    } catch (err) {
      console.error(`[tenantManager] failed to post to Discord for user ${user.id}:`, err.message);
    }
  }
}
