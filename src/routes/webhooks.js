import express from 'express';
import { constructWebhookEvent } from '../billing/stripe.js';
import {
  getUserById,
  getUserByStripeSubscriptionId,
  setUserPlan,
  hasProcessedStripeEvent,
  recordStripeEvent,
} from '../db.js';
import { restartTenant } from '../tenantManager.js';

export const webhooksRouter = express.Router();

const ACTIVE_STATUSES = new Set(['active', 'trialing']);
const VALID_PLANS = new Set(['pro', 'ultra']);

/**
 * Stripe is the source of truth for subscription status. This is what
 * actually downgrades someone on cancellation or a failed renewal payment,
 * independent of whether they ever hit /billing/success. Requires the raw
 * request body to verify the signature — index.js mounts express.raw()
 * for this exact path before the global express.json() middleware runs.
 */
webhooksRouter.post('/webhooks/stripe', (req, res) => {
  const signature = req.headers['stripe-signature'];
  let event;

  try {
    event = constructWebhookEvent(req.body, signature);
  } catch (err) {
    console.warn('[webhooks] Stripe signature verification failed:', err.message);
    return res.status(400).send(`Webhook signature verification failed`);
  }

  // Stripe retries webhooks that don't get a 2xx response — dedupe on event id.
  if (hasProcessedStripeEvent(event.id)) {
    return res.status(200).send('already processed');
  }
  recordStripeEvent(event.id, event.type, event.data.object);

  try {
    handleEvent(event);
  } catch (err) {
    console.error(`[webhooks] error handling ${event.type}:`, err.message);
    // still 200 — we don't want Stripe hammering retries for a bug on our side
  }

  res.status(200).send('ok');
});

function handleEvent(event) {
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object;
      const userId = Number(session.client_reference_id);
      if (!userId) {
        console.warn('[webhooks] checkout.session.completed had no client_reference_id');
        return;
      }
      const planTier = VALID_PLANS.has(session.metadata?.plan) ? session.metadata.plan : 'pro';
      setUserPlan(userId, {
        planTier,
        stripeCustomerId: session.customer,
        stripeSubscriptionId: session.subscription,
        stripeStatus: 'active',
      });
      restartTenant(getUserById(userId));
      console.log(`[webhooks] user ${userId} upgraded to ${planTier} via checkout.session.completed`);
      break;
    }

    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const subscription = event.data.object;
      const user = getUserByStripeSubscriptionId(subscription.id);
      if (!user) {
        console.warn(`[webhooks] no user found for subscription ${subscription.id}`);
        return;
      }

      const isActive = event.type === 'customer.subscription.updated' && ACTIVE_STATUSES.has(subscription.status);
      // Read the plan back off the subscription's own metadata (stamped at
      // checkout via subscription_data.metadata) rather than assuming
      // 'pro' — otherwise every Ultra renewal/update would silently
      // downgrade someone to Pro-level access.
      const subscribedPlan = VALID_PLANS.has(subscription.metadata?.plan) ? subscription.metadata.plan : 'pro';
      const planTier = isActive ? subscribedPlan : 'free';

      setUserPlan(user.id, {
        planTier,
        stripeCustomerId: subscription.customer,
        stripeSubscriptionId: subscription.id,
        stripeStatus: subscription.status,
      });
      restartTenant({ ...user, plan_tier: planTier });
      console.log(`[webhooks] user ${user.id} plan set to ${planTier} via ${event.type} (${subscription.status})`);
      break;
    }

    default:
      break; // ignore anything we didn't subscribe to
  }
}
