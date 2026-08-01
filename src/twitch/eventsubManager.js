import WebSocket from 'ws';
import { config } from '../config.js';
import { getAccessToken } from './tenantAuth.js';

const EVENTSUB_WS_URL = 'wss://eventsub.wss.twitch.tv/ws';
const HELIX_SUBSCRIPTIONS_URL = 'https://api.twitch.tv/helix/eventsub/subscriptions';

const SUBSCRIPTION_TYPES = [
  { type: 'channel.chat.message', version: '1' },
  { type: 'channel.raid', version: '1' },
  { type: 'channel.subscribe', version: '1' },
  { type: 'channel.cheer', version: '1' },
];

/**
 * One EventSub WebSocket connection per tenant (Twitch requires a session
 * per set of subscriptions tied to one user token). tenantManager creates
 * one of these per active streamer and tears it down if they go inactive
 * or downgrade in a way that stops monitoring.
 *
 * Same reconnect-race fix as the self-hosted bot: the "this close was
 * expected" flag lives on the socket object itself, not a closure
 * variable, so a stale close handler can't misfire a duplicate reconnect.
 */
export function connectTenantEventSub(user, { onEvent, onReady, onFatalError }) {
  let activeSocket = null;
  let stopped = false;

  function openSocket(url) {
    if (stopped) return null;
    const socket = new WebSocket(url);

    socket.on('message', async (raw) => {
      const msg = JSON.parse(raw.toString());
      const messageType = msg.metadata?.message_type;

      switch (messageType) {
        case 'session_welcome': {
          const sessionId = msg.payload.session.id;
          const isReconnect = activeSocket !== null;
          const previousSocket = activeSocket;
          activeSocket = socket;

          if (isReconnect && previousSocket) {
            previousSocket.isIntentionalClose = true;
            previousSocket.close();
          } else {
            const ok = await subscribeAll(user, sessionId);
            if (!ok) {
              onFatalError?.(new Error('Failed to create EventSub subscriptions'));
              return;
            }
            onReady?.();
          }
          break;
        }

        case 'session_reconnect':
          openSocket(msg.payload.session.reconnect_url);
          break;

        case 'notification':
          onEvent(msg.payload.subscription.type, msg.payload.event);
          break;

        case 'revocation':
          console.warn(`[eventsubManager] subscription revoked for user ${user.id}:`, msg.payload.subscription);
          break;

        default:
          break;
      }
    });

    socket.on('close', (code) => {
      if (socket.isIntentionalClose || stopped) return;
      console.warn(`[eventsubManager] socket closed for user ${user.id} (code ${code}), reconnecting in 3s`);
      setTimeout(() => openSocket(EVENTSUB_WS_URL), 3000);
    });

    socket.on('error', (err) => {
      console.error(`[eventsubManager] socket error for user ${user.id}:`, err.message);
    });

    return socket;
  }

  async function subscribeAll(user, sessionId) {
    let allOk = true;
    for (const sub of SUBSCRIPTION_TYPES) {
      const ok = await createSubscription(user, sub, sessionId);
      if (!ok) allOk = false;
    }
    return allOk;
  }

  async function createSubscription(user, { type, version }, sessionId) {
    // Each EventSub type has its own required condition shape — this isn't
    // uniform across types. channel.raid in particular does NOT accept
    // broadcaster_user_id; it requires to_broadcaster_user_id (fires when
    // this channel gets raided) or from_broadcaster_user_id (fires when
    // this channel raids someone else). We want incoming raids.
    let condition;
    if (type === 'channel.chat.message') {
      condition = { broadcaster_user_id: user.twitch_user_id, user_id: user.twitch_user_id };
    } else if (type === 'channel.raid') {
      condition = { to_broadcaster_user_id: user.twitch_user_id };
    } else {
      condition = { broadcaster_user_id: user.twitch_user_id };
    }

    const res = await fetch(HELIX_SUBSCRIPTIONS_URL, {
      method: 'POST',
      headers: {
        'Client-Id': config.twitch.clientId,
        Authorization: `Bearer ${getAccessToken(user)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type, version, condition, transport: { method: 'websocket', session_id: sessionId } }),
    });

    if (!res.ok) {
      console.error(`[eventsubManager] failed to subscribe ${type} for user ${user.id} (${res.status}): ${await res.text()}`);
      return false;
    }
    return true;
  }

  openSocket(EVENTSUB_WS_URL);

  return {
    stop() {
      stopped = true;
      if (activeSocket) {
        activeSocket.isIntentionalClose = true;
        activeSocket.close();
      }
    },
  };
}
