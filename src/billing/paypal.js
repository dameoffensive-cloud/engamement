import { config } from '../config.js';

/**
 * Minimal PayPal REST client for Subscriptions (v1) — just what this app
 * needs: an app access token, subscription lookup, and webhook signature
 * verification. See README.md for the one-time dashboard setup (creating
 * the Product/Plan and registering the webhook) that has to happen in the
 * PayPal developer dashboard before any of this works.
 */

let cachedToken = null;
let cachedTokenExpiresAt = 0;

async function getAppAccessToken() {
  if (cachedToken && Date.now() < cachedTokenExpiresAt - 30_000) return cachedToken;

  const basicAuth = Buffer.from(`${config.paypal.clientId}:${config.paypal.clientSecret}`).toString('base64');
  const res = await fetch(`${config.paypal.apiBase}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });

  if (!res.ok) throw new Error(`PayPal auth failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  cachedToken = data.access_token;
  cachedTokenExpiresAt = Date.now() + data.expires_in * 1000;
  return cachedToken;
}

export async function getSubscription(subscriptionId) {
  const token = await getAppAccessToken();
  const res = await fetch(`${config.paypal.apiBase}/v1/billing/subscriptions/${subscriptionId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`PayPal get subscription failed (${res.status}): ${await res.text()}`);
  return res.json();
}

export async function cancelSubscription(subscriptionId, reason = 'Cancelled by user') {
  const token = await getAppAccessToken();
  const res = await fetch(`${config.paypal.apiBase}/v1/billing/subscriptions/${subscriptionId}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok && res.status !== 204) {
    throw new Error(`PayPal cancel subscription failed (${res.status}): ${await res.text()}`);
  }
}

/**
 * Verifies a webhook actually came from PayPal using their
 * verify-webhook-signature endpoint. Always do this before trusting a
 * webhook body — otherwise anyone can POST a fake "subscription activated"
 * event to your endpoint and get Pro for free.
 */
export async function verifyWebhookSignature({ headers, body }) {
  const token = await getAppAccessToken();

  const verificationRequest = {
    auth_algo: headers['paypal-auth-algo'],
    cert_url: headers['paypal-cert-url'],
    transmission_id: headers['paypal-transmission-id'],
    transmission_sig: headers['paypal-transmission-sig'],
    transmission_time: headers['paypal-transmission-time'],
    webhook_id: config.paypal.webhookId,
    webhook_event: body,
  };

  const res = await fetch(`${config.paypal.apiBase}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(verificationRequest),
  });

  if (!res.ok) throw new Error(`PayPal webhook verification request failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  return data.verification_status === 'SUCCESS';
}
