import express from 'express';
import { verifyWebhookSignature } from '../billing/paypal.js';
import { getUserBySubscriptionId, setUserPlan, hasProcessedPaypalEvent, recordPaypalEvent } from '../db.js';
import { restartTenant } from '../tenantManager.js';

export const webhooksRouter = express.Router();

const DOWNGRADE_EVENTS = new Set([
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'PAYMENT.SALE.DENIED',
]);

const ACTIVATE_EVENTS = new Set(['BILLING.SUBSCRIPTION.ACTIVATED', 'BILLING.SUBSCRIPTION.RE-ACTIVATED']);

/**
 * PayPal is the source of truth for subscription status — this webhook is
 * what actually downgrades someone if a payment fails or they cancel
 * directly through PayPal instead of our dashboard. Always verify the
 * signature before trusting the payload (see paypal.js) — otherwise anyone
 * can forge a "subscription activated" POST here and get Pro for free.
 */
webhooksRouter.post('/webhooks/paypal', async (req, res) => {
  const body = req.body;
  const eventId = body?.id;

  try {
    const verified = await verifyWebhookSignature({ headers: req.headers, body });
    if (!verified) {
      console.warn('[webhooks] PayPal signature verification failed, rejecting');
      return res.status(400).send('invalid signature');
    }
  } catch (err) {
    console.error('[webhooks] verification error:', err.message);
    return res.status(500).send('verification error');
  }

  // PayPal retries webhooks that don't get a 2xx response — dedupe on event id.
  if (eventId && hasProcessedPaypalEvent(eventId)) {
    return res.status(200).send('already processed');
  }
  if (eventId) recordPaypalEvent(eventId, body.event_type, body);

  const subscriptionId = body?.resource?.id || body?.resource?.billing_agreement_id;
  const eventType = body?.event_type;

  if (subscriptionId && (DOWNGRADE_EVENTS.has(eventType) || ACTIVATE_EVENTS.has(eventType))) {
    const user = getUserBySubscriptionId(subscriptionId);
    if (user) {
      const planTier = ACTIVATE_EVENTS.has(eventType) ? 'pro' : 'free';
      setUserPlan(user.id, { planTier, paypalSubscriptionId: subscriptionId, paypalStatus: eventType });
      restartTenant({ ...user, plan_tier: planTier });
      console.log(`[webhooks] user ${user.id} plan set to ${planTier} via ${eventType}`);
    } else {
      console.warn(`[webhooks] no user found for subscription ${subscriptionId} (event ${eventType})`);
    }
  }

  res.status(200).send('ok');
});
