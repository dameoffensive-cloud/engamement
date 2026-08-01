import express from 'express';
import { config } from '../config.js';
import { getUserById, updateUserSettings, getUsage } from '../db.js';
import { restartTenant } from '../tenantManager.js';
import { requireLogin } from './auth.js';
import { DEFAULT_CHAT_TEMPLATE, DEFAULT_DISCORD_TEMPLATE, MAX_TEMPLATE_LENGTH } from '../messageTemplates.js';
import { SENSITIVITY_PRESETS, WINDOW_SECONDS } from '../spikeDetector.js';

export const dashboardRouter = express.Router();

dashboardRouter.get('/dashboard', requireLogin, (req, res) => {
  const user = getUserById(req.session.userId);
  const usage = getUsage(user.id);

  res.render('dashboard', {
    user,
    usage,
    freeCap: config.plan.freeClipMonthlyCap,
    discordInviteUrl: config.discord.inviteUrl,
    isPro: user.plan_tier === 'pro',
    defaultChatTemplate: DEFAULT_CHAT_TEMPLATE,
    defaultDiscordTemplate: DEFAULT_DISCORD_TEMPLATE,
    sensitivityPresets: SENSITIVITY_PRESETS,
    windowSeconds: WINDOW_SECONDS,
  });
});

dashboardRouter.post('/settings', requireLogin, (req, res) => {
  const user = getUserById(req.session.userId);
  const { discordChannelId, autoPost, chatMessageTemplate, discordMessageTemplate } = req.body;
  let { sensitivity } = req.body;

  // Sensitivity is a pro perk — free tier stays locked to medium regardless
  // of what's posted.
  if (user.plan_tier !== 'pro') sensitivity = 'medium';
  if (!['low', 'medium', 'high'].includes(sensitivity)) sensitivity = 'medium';

  updateUserSettings(user.id, {
    discordChannelId: discordChannelId?.trim() || null,
    sensitivity,
    autoPost: autoPost === 'on' || autoPost === 'true',
    // Blank field = "use the default" rather than storing an empty string,
    // so future default-copy improvements still reach anyone who never
    // customized theirs.
    chatMessageTemplate: chatMessageTemplate?.trim().slice(0, MAX_TEMPLATE_LENGTH) || null,
    discordMessageTemplate: discordMessageTemplate?.trim().slice(0, MAX_TEMPLATE_LENGTH) || null,
  });

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard');
});
