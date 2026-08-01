import express from 'express';
import cookieSession from 'cookie-session';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import './db.js'; // ensures schema is created before anything else runs
import { DiscordBot } from './discord/discordBot.js';
import { initTenantManager, startAllActiveTenants } from './tenantManager.js';
import { authRouter } from './routes/auth.js';
import { youtubeAuthRouter } from './routes/youtubeAuth.js';
import { dashboardRouter } from './routes/dashboard.js';
import { billingRouter } from './routes/billing.js';
import { webhooksRouter } from './routes/webhooks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const app = express();

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.use(express.static(path.join(__dirname, 'public')));

  // Stripe's webhook signature check needs the raw, unparsed request body,
  // so this has to be mounted (and matched) BEFORE the general
  // express.json() below — otherwise the JSON parser consumes the stream
  // and hands the webhook route an already-parsed object instead of the
  // exact bytes Stripe signed.
  app.use('/webhooks/stripe', express.raw({ type: 'application/json' }));
  app.use(webhooksRouter);

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(
    cookieSession({
      name: 'growlive_session',
      secret: config.sessionSecret,
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      httpOnly: true,
      sameSite: 'lax',
    })
  );

  app.get('/', (req, res) => {
    if (req.session?.userId) return res.redirect('/dashboard');
    res.render('landing', { freeCap: config.plan.freeClipMonthlyCap, prices: config.plan.prices, baseUrl: config.baseUrl });
  });

  app.use(authRouter);
  app.use(youtubeAuthRouter);
  app.use(dashboardRouter);
  app.use(billingRouter);

  app.get('/health', (req, res) => res.json({ ok: true }));

  const discordBot = new DiscordBot();
  await discordBot.login();
  initTenantManager(discordBot);
  startAllActiveTenants();

  app.listen(config.port, () => {
    console.log(`[index] GrowLive listening on ${config.baseUrl} (port ${config.port})`);
  });
}

main().catch((err) => {
  console.error('[index] fatal startup error:', err);
  process.exit(1);
});
