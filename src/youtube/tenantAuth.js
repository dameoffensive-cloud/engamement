import { refreshToken as refreshGoogleToken } from './oauth.js';
import { updateYoutubeTokens } from '../db.js';

// Same pattern as twitch/tenantAuth.js: in-memory live token cache per user,
// refreshed on 401 and persisted back to the DB.
const liveTokens = new Map(); // userId -> accessToken

export function primeYoutubeToken(user) {
  if (user.youtube_access_token) liveTokens.set(user.id, user.youtube_access_token);
}

export function getYoutubeAccessToken(user) {
  return liveTokens.get(user.id) || user.youtube_access_token;
}

async function doRefresh(user) {
  const data = await refreshGoogleToken(user.youtube_refresh_token);
  liveTokens.set(user.id, data.access_token);
  updateYoutubeTokens(user.id, {
    accessToken: data.access_token,
    // Google usually doesn't return a new refresh_token on refresh — keep the old one.
    refreshToken: data.refresh_token || user.youtube_refresh_token,
  });
  console.log(`[youtube/tenantAuth] refreshed token for user ${user.id}`);
  return data.access_token;
}

export async function youtubeFetchAs(user, url, options = {}) {
  const doFetch = (token) =>
    fetch(url, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
    });

  let res = await doFetch(getYoutubeAccessToken(user));

  if (res.status === 401) {
    const newToken = await doRefresh(user);
    res = await doFetch(newToken);
  }

  return res;
}
