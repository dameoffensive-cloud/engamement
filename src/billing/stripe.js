import Stripe from 'stripe';
import { config } from '../config.js';

export const stripe = new Stripe(config.stripe.secretKey);

const PRICE_ID_BY_PLAN = {
  pro: () => config.stripe.proPriceId,
  ultra: () => config.stripe.ultraPriceId,
};

/**
 * Creates a Stripe Checkout session for the given plan ('pro' | 'ultra').
 * We stamp `client_reference_id` with our internal user id, AND the plan
 * name in `metadata`, so the webhook handler can both link the resulting
 * subscription back to the right row and know which plan to grant —
 * without needing the customer to already exist in our DB.
 */
export async function createCheckoutSession(user, planKey) {
  const priceId = PRICE_ID_BY_PLAN[planKey]?.();
  if (!priceId) throw new Error(`Unknown or unconfigured plan: ${planKey}`);

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    client_reference_id: String(user.id),
    metadata: { plan: planKey, userId: String(user.id) },
    subscription_data: { metadata: { plan: planKey, userId: String(user.id) } },
    customer_email: undefined, // Twitch doesn't reliably give us email; let Stripe collect it
    success_url: `${config.baseUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.baseUrl}/dashboard`,
    // If they already have a Stripe customer from a previous subscription,
    // reuse it instead of creating a duplicate.
    customer: user.stripe_customer_id || undefined,
  });
  return session;
}

export async function getCheckoutSession(sessionId) {
  return stripe.checkout.sessions.retrieve(sessionId, { expand: ['subscription'] });
}

export async function cancelSubscription(subscriptionId) {
  return stripe.subscriptions.cancel(subscriptionId);
}

export async function getSubscription(subscriptionId) {
  return stripe.subscriptions.retrieve(subscriptionId);
}

/**
 * Verifies a webhook payload actually came from Stripe using the signing
 * secret from the dashboard. Requires the RAW (unparsed) request body —
 * see index.js, which mounts express.raw() specifically for this route
 * before the global express.json() middleware.
 */
export function constructWebhookEvent(rawBody, signatureHeader) {
  return stripe.webhooks.constructEvent(rawBody, signatureHeader, config.stripe.webhookSecret);
}
