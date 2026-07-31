import express from 'express';
import { config } from '../config.js';
import { getUserById, updateUserSettings, getUsage } from '../db.js';
import { restartTenant } from '../tenantManager.js';
import { requireLogin } from './auth.js';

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
  });
});

dashboardRouter.post('/settings', requireLogin, (req, res) => {
  const user = getUserById(req.session.userId);
  const { discordChannelId, autoPost } = req.body;
  let { sensitivity } = req.body;

  // Sensitivity is a pro perk — free tier stays locked to medium regardless
  // of what's posted.
  if (user.plan_tier !== 'pro') sensitivity = 'medium';
  if (!['low', 'medium', 'high'].includes(sensitivity)) sensitivity = 'medium';

  updateUserSettings(user.id, {
    discordChannelId: discordChannelId?.trim() || null,
    sensitivity,
    autoPost: autoPost === 'on' || autoPost === 'true',
  });

  restartTenant(getUserById(user.id));
  res.redirect('/dashboard');
});
