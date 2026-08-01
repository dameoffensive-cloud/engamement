import express from 'express';
import { createCheckoutSession, getCheckoutSession, cancelSubscription } from '../billing/stripe.js';
import { setUserPlan, getUserById } from '../db.js';
import { restartTenant } from '../tenantManager.js';
import { requireLogin } from './auth.js';

export const billingRouter = express.Router();

/**
 * Kicks off a Stripe Checkout session and sends the browser straight to
 * Stripe's hosted payment page — no custom form or client-side JS needed.
 */
billingRouter.get('/billing/subscribe', requireLogin, async (req, res) => {
  const user = getUserById(req.session.userId);
  try {
    const session = await createCheckoutSession(user);
    res.redirect(303, session.url);
  } catch (err) {
    console.error('[billing] failed to create checkout session:', err.message);
    res.status(500).send('Could not start checkout — please try again.');
  }
});

/**
 * Stripe redirects here after a successful checkout. The webhook
 * (checkout.session.completed) is the real source of truth and usually
 * arrives within a second or two, but we also check the session directly
 * here so the user gets instant "you're Pro now" feedback instead of
 * waiting on webhook timing.
 */
billingRouter.get('/billing/success', requireLogin, async (req, res) => {
  const { session_id } = req.query;
  if (!session_id) return res.redirect('/dashboard');

  try {
    const session = await getCheckoutSession(session_id);
    if (session.payment_status === 'paid' || session.status === 'complete') {
      const subscription = session.subscription; // expanded object
      setUserPlan(req.session.userId, {
        planTier: 'pro',
        stripeCustomerId: session.customer,
        stripeSubscriptionId: subscription?.id || session.subscription,
        stripeStatus: subscription?.status || 'active',
      });
      restartTenant(getUserById(req.session.userId));
    }
  } catch (err) {
    console.error('[billing] failed to confirm checkout session:', err.message);
    // fall through — webhook will reconcile even if this lookup failed
  }

  res.redirect('/dashboard');
});

billingRouter.post('/billing/cancel', requireLogin, async (req, res) => {
  const user = getUserById(req.session.userId);
  if (!user.stripe_subscription_id) return res.redirect('/dashboard');

  try {
    await cancelSubscription(user.stripe_subscription_id);
  } catch (err) {
    console.error('[billing] cancel failed:', err.message);
    // fall through and downgrade locally anyway — webhook will reconcile
  }

  setUserPlan(user.id, {
    planTier: 'free',
    stripeCustomerId: user.stripe_customer_id,
    stripeSubscriptionId: user.stripe_subscription_id,
    stripeStatus: 'canceled',
  });
  restartTenant(getUserById(user.id));

  res.redirect('/dashboard');
});
