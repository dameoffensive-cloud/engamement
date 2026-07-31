import express from 'express';
import { config } from '../config.js';
import { getSubscription, cancelSubscription } from '../billing/paypal.js';
import { setUserPlan, getUserById } from '../db.js';
import { restartTenant } from '../tenantManager.js';
import { requireLogin } from './auth.js';

export const billingRouter = express.Router();

billingRouter.get('/billing/subscribe', requireLogin, (req, res) => {
  res.render('subscribe', {
    paypalClientId: config.paypal.clientId,
    paypalPlanId: config.paypal.planId,
  });
});

/**
 * Called from the frontend's PayPal button onApprove() with the
 * subscriptionID PayPal handed back after the buyer approved. We don't
 * trust the client's word for it — we look the subscription up on PayPal's
 * side and only grant Pro if it's genuinely ACTIVE. The webhook handler is
 * the source of truth for ongoing status (cancellations, payment failures);
 * this confirm step just gives the user instant feedback instead of making
 * them wait for the webhook to land.
 */
billingRouter.post('/billing/confirm', requireLogin, async (req, res) => {
  const { subscriptionID } = req.body;
  if (!subscriptionID) return res.status(400).json({ error: 'subscriptionID required' });

  try {
    const sub = await getSubscription(subscriptionID);
    if (sub.status !== 'ACTIVE') {
      return res.status(400).json({ error: `Subscription status is ${sub.status}, not ACTIVE` });
    }

    setUserPlan(req.session.userId, {
      planTier: 'pro',
      paypalSubscriptionId: subscriptionID,
      paypalStatus: sub.status,
    });

    const user = getUserById(req.session.userId);
    restartTenant(user);

    res.json({ ok: true });
  } catch (err) {
    console.error('[billing] confirm failed:', err.message);
    res.status(500).json({ error: 'Failed to confirm subscription' });
  }
});

billingRouter.post('/billing/cancel', requireLogin, async (req, res) => {
  const user = getUserById(req.session.userId);
  if (!user.paypal_subscription_id) return res.redirect('/dashboard');

  try {
    await cancelSubscription(user.paypal_subscription_id, 'Cancelled from dashboard');
  } catch (err) {
    console.error('[billing] cancel failed:', err.message);
    // fall through and downgrade locally anyway — webhook will reconcile
  }

  setUserPlan(user.id, { planTier: 'free', paypalSubscriptionId: user.paypal_subscription_id, paypalStatus: 'CANCELLED' });
  restartTenant(getUserById(user.id));

  res.redirect('/dashboard');
});
