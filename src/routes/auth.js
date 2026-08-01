import express from 'express';
import crypto from 'node:crypto';
import { buildAuthorizeUrl, exchangeCodeForToken, getUser } from '../twitch/oauth.js';
import { upsertUserFromTwitch } from '../db.js';
import { startTenant } from '../tenantManager.js';

export const authRouter = express.Router();

export function requireLogin(req, res, next) {
  if (!req.session?.userId) return res.redirect('/');
  next();
}

authRouter.get('/auth/twitch', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  res.redirect(buildAuthorizeUrl(state));
});

authRouter.get('/auth/twitch/callback', async (req, res) => {
  const { code, state, error } = req.query;

  if (error) return res.status(400).send(`Twitch login failed: ${error}`);
  if (!code || !state || state !== req.session.oauthState) {
    return res.status(400).send('Invalid OAuth state — please try logging in again.');
  }
  delete req.session.oauthState;

  try {
    const tokenData = await exchangeCodeForToken(code);
    const twitchUser = await getUser(tokenData.access_token);

    const user = upsertUserFromTwitch({
      twitchUserId: twitchUser.id,
      twitchLogin: twitchUser.login,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
    });

    req.session.userId = user.id;

    // Monitoring starts as soon as they've logged in — even on Free tier,
    // with no Discord channel configured, since Free just posts back into
    // their own Twitch chat. Discord posting (Pro) is gated separately
    // inside tenantManager's handleSpike.
    startTenant(user);

    res.redirect('/dashboard');
  } catch (err) {
    console.error('[auth] Twitch callback failed:', err.message);
    res.status(500).send('Login failed, please try again.');
  }
});

authRouter.post('/logout', (req, res) => {
  req.session = null;
  res.redirect('/');
});
