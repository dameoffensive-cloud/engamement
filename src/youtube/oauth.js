import { config } from '../config.js';

/**
 * Google's OAuth 2.0 Authorization Code flow — separate app/credentials
 * from Twitch, created in Google Cloud Console (APIs & Services →
 * Credentials → OAuth client ID, type "Web application"). Requires the
 * YouTube Data API v3 to be enabled on that project.
 */
export function buildAuthorizeUrl(state) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', config.google.clientId);
  url.searchParams.set('redirect_uri', config.google.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', config.google.scopes.join(' '));
  url.searchParams.set('access_type', 'offline'); // needed to get a refresh_token
  url.searchParams.set('prompt', 'consent'); // force refresh_token on repeat logins too
  url.searchParams.set('state', state);
  return url.toString();
}

export async function exchangeCodeForToken(code) {
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    client_secret: config.google.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: config.google.redirectUri,
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status}): ${await res.text()}`);
  return res.json(); // { access_token, refresh_token, expires_in, scope, token_type }
}

export async function refreshToken(refreshTokenValue) {
  const params = new URLSearchParams({
    client_id: config.google.clientId,
    client_secret: config.google.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshTokenValue,
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!res.ok) throw new Error(`Google token refresh failed (${res.status}): ${await res.text()}`);
  return res.json(); // note: refresh responses usually do NOT include a new refresh_token
}

/** Fetches the authorized user's own YouTube channel id (mine=true). */
export async function getOwnChannel(accessToken) {
  const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`YouTube channels.list failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  return data.items?.[0];
}
