import express from 'express';
import { config } from '../config.js';
import {
  getUserById,
  updateUserSettings,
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

dashboardRouter.get('/dashboard', requireLogin, (req, res) => {
  const user = getUserById(req.session.userId);
  const usage = getUsage(user.id);
  const isPro = isProOrAbove(user);
  const ultra = isUltra(user);
  const channelLimit = config.plan.discordChannelLimits[user.plan_tier] ?? 0;

  res.render('dashboard', {
    user,
    usage,
    freeCap: config.plan.freeClipMonthlyCap,
    discordInviteUrl: config.discord.inviteUrl,
    isPro,
    isUltra: ultra,
    prices: config.plan.prices,
    defaultChatTemplate: DEFAULT_CHAT_TEMPLATE,
    defaultDiscordTemplate: DEFAULT_DISCORD_TEMPLATE,
    sensitivityPresets: SENSITIVITY_PRESETS,
    windowSeconds: WINDOW_SECONDS,
    discordChannels: getDiscordChannels(user.id),
    channelLimit: channelLimit === Infinity ? null : channelLimit,
    discoveryAvailable: !!config.discovery.channelId,
    channelError: req.query.channelError || null,
    recentClips: getRecentClips(user.id),
    contentTypes: CONTENT_TYPES,
  });
});

dashboardRouter.post('/settings', requireLogin, (req, res) => {
  const user = getUserById(req.session.userId);
  const { autoPost, chatMessageTemplate, discordMessageTemplate, discoveryOptIn, sensitivityMode } = req.body;
  let { sensitivity, customVelocityMultiplier, customMinMessages, customCooldownSeconds } = req.body;

  const isPro = isProOrAbove(user);

  // Sensitivity is a pro+ perk — free tier stays locked to medium regardless
  // of what's posted.
  if (!isPro) sensitivity = 'medium';
  if (!['low', 'medium', 'high'].includes(sensitivity)) sensitivity = 'medium';

  const useCustom = isPro && sensitivityMode === 'custom';

  updateUserSettings(user.id, {
    sensitivity,
    autoPost: autoPost === 'on' || autoPost === 'true',
    // Blank field = "use the default" rather than storing an empty string,
    // so future default-copy improvements still reach anyone who never
    // customized theirs.
    chatMessageTemplate: chatMessageTemplate?.trim().slice(0, MAX_TEMPLATE_LENGTH) || null,
    discordMessageTemplate: discordMessageTemplate?.trim().slice(0, MAX_TEMPLATE_LENGTH) || null,
    discoveryOptIn: discoveryOptIn === 'on' || discoveryOptIn === 'true',
    sensitivityMode: useCustom ? 'custom' : 'preset',
    customVelocityMultiplier: useCustom ? clampNumber(customVelocityMultiplier, 1.1, 20) : null,
    customMinMessages: useCustom ? clampNumber(customMinMessages, 1, 500, true) : null,
    customCooldownSeconds: useCustom ? clampNumber(customCooldownSeconds, 10, 3600, true) : null,
  });

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard');
});

function clampNumber(value, min, max, integer = false) {
  let n = Number(value);
  if (!Number.isFinite(n)) return min;
  if (integer) n = Math.round(n);
  return Math.min(Math.max(n, min), max);
}

dashboardRouter.post('/settings/discord-channels/add', requireLogin, (req, res) => {
  const user = getUserById(req.session.userId);
  const channelId = req.body.channelId?.trim();
  const limit = config.plan.discordChannelLimits[user.plan_tier] ?? 0;

  if (!channelId) return res.redirect('/dashboard');
  if (!isProOrAbove(user)) return res.redirect('/dashboard?channelError=' + encodeURIComponent('Custom Discord channels are a Pro/Ultra feature.'));

  const result = addDiscordChannel(user.id, channelId, limit);
  if (!result.ok) {
    return res.redirect('/dashboard?channelError=' + encodeURIComponent(result.reason));
  }

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard');
});

dashboardRouter.post('/settings/discord-channels/remove', requireLogin, (req, res) => {
  const user = getUserById(req.session.userId);
  const channelId = req.body.channelId?.trim();
  if (channelId) removeDiscordChannel(user.id, channelId);

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard');
});

const VALID_CONTENT_TYPES = new Set(CONTENT_TYPES.map((t) => t.value));

dashboardRouter.post('/clips/:id/content-type', requireLogin, (req, res) => {
  const clipId = Number(req.params.id);
  const contentType = req.body.contentType || '';

  if (!Number.isInteger(clipId) || !VALID_CONTENT_TYPES.has(contentType)) {
    return res.redirect('/dashboard');
  }

  // setClipContentType scopes the UPDATE to (id AND user_id), so this is
  // also how we make sure someone can't tag another user's clip by just
  // guessing an id — it silently no-ops instead of erroring.
  setClipContentType(clipId, req.session.userId, contentType);
  res.redirect('/dashboard');
});
