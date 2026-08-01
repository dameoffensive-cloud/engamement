// Deprecated: billing moved to Stripe (see src/billing/stripe.js).
//
// This file is kept only so the history of why is visible in the repo —
// PayPal Subscriptions requires "Reference Transactions" to be enabled on
// the merchant's PayPal Business account (a manual approval from PayPal
// support), and PayPal-processed-through-Stripe is only available to
// Stripe accounts based in the EU/UK/CH/NO. Neither was available for this
// deployment, so billing runs on Stripe Checkout + Billing (cards) instead.
// Nothing in the app imports this file anymore — safe to delete.
