import { config } from '../config.js';

/**
 * Twitch's Authorization Code OAuth flow — used both to log a streamer into
 * the dashboard AND to get a token scoped to `clips:edit` on their own
 * channel, since it's their account authorizing our app.
 */
export function buildAuthorizeUrl(state) {
  const url = new URL('https://id.twitch.tv/oauth2/authorize');
  url.searchParams.set('client_id', config.twitch.clientId);
  url.searchParams.set('redirect_uri', config.twitch.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', config.twitch.scopes.join(' '));
  url.searchParams.set('state', state);
  return url.toString();
}

export async function exchangeCodeForToken(code) {
  const params = new URLSearchParams({
    client_id: config.twitch.clientId,
    client_secret: config.twitch.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: config.twitch.redirectUri,
  });

  const res = await fetch(`https://id.twitch.tv/oauth2/token?${params.toString()}`, { method: 'POST' });
  if (!res.ok) throw new Error(`Twitch token exchange failed (${res.status}): ${await res.text()}`);
  return res.json(); // { access_token, refresh_token, expires_in, scope, token_type }
}

export async function refreshToken(refreshTokenValue) {
  const params = new URLSearchParams({
    client_id: config.twitch.clientId,
    client_secret: config.twitch.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshTokenValue,
  });

  const res = await fetch(`https://id.twitch.tv/oauth2/token?${params.toString()}`, { method: 'POST' });
  if (!res.ok) throw new Error(`Twitch token refresh failed (${res.status}): ${await res.text()}`);
  return res.json();
}

export async function getUser(accessToken) {
  const res = await fetch('https://api.twitch.tv/helix/users', {
    headers: { 'Client-Id': config.twitch.clientId, Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Twitch get user failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  return data.data?.[0];
}
