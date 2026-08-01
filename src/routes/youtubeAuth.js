import express from 'express';
import crypto from 'node:crypto';
import { buildAuthorizeUrl, exchangeCodeForToken, getOwnChannel } from '../youtube/oauth.js';
import { getUserById, setYoutubeConnection, clearYoutubeConnection } from '../db.js';
import { restartTenant, isUltra } from '../tenantManager.js';
import { requireLogin } from './auth.js';

export const youtubeAuthRouter = express.Router();

function requireUltra(req, res, next) {
  const user = getUserById(req.session.userId);
  if (!isUltra(user)) {
    return res.status(403).send('YouTube linking is an Ultra-tier feature. Upgrade to Ultra first, then link YouTube from your dashboard.');
  }
  next();
}

youtubeAuthRouter.get('/auth/youtube', requireLogin, requireUltra, (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.youtubeOauthState = state;
  res.redirect(buildAuthorizeUrl(state));
});

youtubeAuthRouter.get('/auth/youtube/callback', requireLogin, async (req, res) => {
  const { code, state, error } = req.query;

  if (error) return res.status(400).send(`YouTube linking failed: ${error}`);
  if (!code || !state || state !== req.session.youtubeOauthState) {
    return res.status(400).send('Invalid OAuth state — please try linking YouTube again.');
  }
  delete req.session.youtubeOauthState;

  try {
    const tokenData = await exchangeCodeForToken(code);
    const channel = await getOwnChannel(tokenData.access_token);

    if (!channel) {
      return res.status(400).send('Could not find a YouTube channel on that Google account.');
    }
    if (!tokenData.refresh_token) {
      // Happens if the user previously authorized and Google decided not to
      // issue a new refresh_token — access_type=offline + prompt=consent in
      // oauth.js should prevent this, but guard anyway since without a
      // refresh_token we can't do long-running monitoring.
      return res
        .status(400)
        .send('Google did not return a refresh token. Try again — if it keeps happening, revoke GrowLive\'s access in your Google account settings first, then retry.');
    }

    setYoutubeConnection(req.session.userId, {
      channelId: channel.id,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
    });

    restartTenant(getUserById(req.session.userId));
    res.redirect('/dashboard');
  } catch (err) {
    console.error('[youtubeAuth] callback failed:', err.message);
    res.status(500).send('Linking YouTube failed, please try again.');
  }
});

youtubeAuthRouter.post('/auth/youtube/unlink', requireLogin, (req, res) => {
  clearYoutubeConnection(req.session.userId);
  restartTenant(getUserById(req.session.userId));
  res.redirect('/dashboard');
});
