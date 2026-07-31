import { config } from '../config.js';
import { refreshToken as refreshTwitchToken } from './oauth.js';
import { updateUserTokens } from '../db.js';

// Small in-memory cache of live access tokens per user id, seeded from the
// DB row and updated in place whenever we refresh. Avoids hitting the DB on
// every single Helix call.
const liveTokens = new Map(); // userId -> accessToken

export function primeToken(user) {
  liveTokens.set(user.id, user.twitch_access_token);
}

export function getAccessToken(user) {
  return liveTokens.get(user.id) || user.twitch_access_token;
}

async function doRefresh(user) {
  const data = await refreshTwitchToken(user.twitch_refresh_token);
  liveTokens.set(user.id, data.access_token);
  updateUserTokens(user.id, {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || user.twitch_refresh_token,
  });
  console.log(`[tenantAuth] refreshed token for user ${user.id} (${user.twitch_login})`);
  return data.access_token;
}

/**
 * twitchFetch scoped to a specific tenant's tokens. Retries once on 401
 * after refreshing, same pattern as the self-hosted bot's twitchAuth.js.
 */
export async function twitchFetchAs(user, url, options = {}) {
  const doFetch = (token) =>
    fetch(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        'Client-Id': config.twitch.clientId,
        Authorization: `Bearer ${token}`,
      },
    });

  let res = await doFetch(getAccessToken(user));

  if (res.status === 401) {
    const newToken = await doRefresh(user);
    res = await doFetch(newToken);
  }

  return res;
}
