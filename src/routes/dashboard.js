import express from 'express';
import { config } from '../config.js';
import {
  getUserById,
  updateTwitchSettings,
  updateDiscordSettings,
  updateDiscoverySettings,
  getUsage,
  getDiscordChannels,
  addDiscordChannel,
  removeDiscordChannel,
  getRecentClips,
  setClipContentType,
} from '../db.js';
import { restartTenant, isProOrAbove, isUltra } from '../tenantManager.js';
import { requireLogin } from './auth.js';
import { DEFAULT_CHAT_TEMPLATE, DEFAULT_DISCORD_TEMPLATE, MAX_TEMPLATE_LENGTH } from '../messageTemplates.js';
import { SENSITIVITY_PRESETS, WINDOW_SECONDS } from '../spikeDetector.js';
import { CONTENT_TYPES } from '../contentTypes.js';

export const dashboardRouter = express.Router();

// Every dashboard page needs the same handful of plan/tier values, so build
// them once per request instead of repeating this in each route.
dashboardRouter.use('/dashboard', requireLogin, (req, res, next) => {
  const user = getUserById(req.session.userId);
  res.locals.user = user;
  res.locals.isPro = isProOrAbove(user);
  res.locals.isUltra = isUltra(user);
  next();
});

function clampNumber(value, min, max, integer = false) {
  let n = Number(value);
  if (!Number.isFinite(n)) return min;
  if (integer) n = Math.round(n);
  return Math.min(Math.max(n, min), max);
}

// --- Overview (plan status + Discovery opt-in) ----------------------------

dashboardRouter.get('/dashboard', (req, res) => {
  const { user } = res.locals;
  res.render('dashboard/overview', {
    usage: getUsage(user.id),
    freeCap: config.plan.freeClipMonthlyCap,
    prices: config.plan.prices,
    discoveryAvailable: !!config.discovery.channelId,
  });
});

dashboardRouter.post('/dashboard/discovery', (req, res) => {
  const { user } = res.locals;
  updateDiscoverySettings(user.id, { discoveryOptIn: req.body.discoveryOptIn === 'on' || req.body.discoveryOptIn === 'true' });
  restartTenant(getUserById(user.id));
  res.redirect('/dashboard');
});

// --- Twitch (chat template + sensitivity) ---------------------------------

dashboardRouter.get('/dashboard/twitch', (req, res) => {
  const { user } = res.locals;
  res.render('dashboard/twitch', {
    defaultChatTemplate: DEFAULT_CHAT_TEMPLATE,
    sensitivityPresets: SENSITIVITY_PRESETS,
    windowSeconds: WINDOW_SECONDS,
  });
});

dashboardRouter.post('/dashboard/twitch', (req, res) => {
  const { user, isPro } = res.locals;
  const { chatMessageTemplate, sensitivityMode } = req.body;
  let { sensitivity, customVelocityMultiplier, customMinMessages, customCooldownSeconds } = req.body;

  // Sensitivity is a pro+ perk — free tier stays locked to medium regardless
  // of what's posted.
  if (!isPro) sensitivity = 'medium';
  if (!['low', 'medium', 'high'].includes(sensitivity)) sensitivity = 'medium';

  const useCustom = isPro && sensitivityMode === 'custom';

  updateTwitchSettings(user.id, {
    sensitivity,
    // Blank field = "use the default" rather than storing an empty string,
    // so future default-copy improvements still reach anyone who never
    // customized theirs.
    chatMessageTemplate: chatMessageTemplate?.trim().slice(0, MAX_TEMPLATE_LENGTH) || null,
    sensitivityMode: useCustom ? 'custom' : 'preset',
    customVelocityMultiplier: useCustom ? clampNumber(customVelocityMultiplier, 1.1, 20) : null,
    customMinMessages: useCustom ? clampNumber(customMinMessages, 1, 500, true) : null,
    customCooldownSeconds: useCustom ? clampNumber(customCooldownSeconds, 10, 3600, true) : null,
  });

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard/twitch');
});

// --- Discord (message template + auto-post + channels) --------------------

dashboardRouter.get('/dashboard/discord', (req, res) => {
  const { user, isPro, isUltra: ultra } = res.locals;
  const channelLimit = config.plan.discordChannelLimits[user.plan_tier] ?? 0;
  res.render('dashboard/discord', {
    defaultDiscordTemplate: DEFAULT_DISCORD_TEMPLATE,
    discordInviteUrl: config.discord.inviteUrl,
    discordChannels: getDiscordChannels(user.id),
    channelLimit: channelLimit === Infinity ? null : channelLimit,
    channelError: req.query.channelError || null,
  });
});

dashboardRouter.post('/dashboard/discord', (req, res) => {
  const { user } = res.locals;
  const { discordMessageTemplate, autoPost } = req.body;

  updateDiscordSettings(user.id, {
    autoPost: autoPost === 'on' || autoPost === 'true',
    discordMessageTemplate: discordMessageTemplate?.trim().slice(0, MAX_TEMPLATE_LENGTH) || null,
  });

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard/discord');
});

dashboardRouter.post('/dashboard/discord/channels/add', (req, res) => {
  const { user } = res.locals;
  const channelId = req.body.channelId?.trim();
  const limit = config.plan.discordChannelLimits[user.plan_tier] ?? 0;

  if (!channelId) return res.redirect('/dashboard/discord');
  if (!isProOrAbove(user)) return res.redirect('/dashboard/discord?channelError=' + encodeURIComponent('Custom Discord channels are a Pro/Ultra feature.'));

  const result = addDiscordChannel(user.id, channelId, limit);
  if (!result.ok) {
    return res.redirect('/dashboard/discord?channelError=' + encodeURIComponent(result.reason));
  }

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard/discord');
});

dashboardRouter.post('/dashboard/discord/channels/remove', (req, res) => {
  const { user } = res.locals;
  const channelId = req.body.channelId?.trim();
  if (channelId) removeDiscordChannel(user.id, channelId);

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard/discord');
});

// --- YouTube (connect/unlink lives in routes/youtubeAuth.js; this is just
// the display page) --------------------------------------------------------

dashboardRouter.get('/dashboard/youtube', (req, res) => {
  res.render('dashboard/youtube', {
    prices: config.plan.prices,
  });
});

// --- Clip history -----------------------------------------------------

dashboardRouter.get('/dashboard/clips', (req, res) => {
  const { user } = res.locals;
  res.render('dashboard/clips', {
    recentClips: getRecentClips(user.id),
    contentTypes: CONTENT_TYPES,
  });
});

const VALID_CONTENT_TYPES = new Set(CONTENT_TYPES.map((t) => t.value));

dashboardRouter.post('/dashboard/clips/:id/content-type', (req, res) => {
  const clipId = Number(req.params.id);
  const contentType = req.body.contentType || '';

  if (Number.isInteger(clipId) && VALID_CONTENT_TYPES.has(contentType)) {
    // setClipContentType scopes the UPDATE to (id AND user_id), so this is
    // also how we make sure someone can't tag another user's clip by just
    // guessing an id — it silently no-ops instead of erroring.
    setClipContentType(clipId, req.session.userId, contentType);
  }
  res.redirect('/dashboard/clips');
});
