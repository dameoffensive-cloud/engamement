import { twitchFetchAs } from './tenantAuth.js';

const SEND_CHAT_MESSAGE_URL = 'https://api.twitch.tv/helix/chat/messages';

/**
 * Posts a message into the streamer's own Twitch chat, sent as them (their
 * own OAuth token, scoped with user:write:chat). This is the Free-tier
 * notification — it stays inside Twitch, for people already watching,
 * rather than going out to Discord (that's the Pro-tier addition).
 */
export async function sendChatMessage(user, message) {
  const res = await twitchFetchAs(user, SEND_CHAT_MESSAGE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      broadcaster_id: user.twitch_user_id,
      sender_id: user.twitch_user_id,
      message,
    }),
  });

  if (!res.ok) {
    console.warn(`[chatSender] failed to send chat message for user ${user.id} (${res.status}): ${await res.text()}`);
    return false;
  }

  const data = await res.json();
  const result = data.data?.[0];
  if (result && result.is_sent === false) {
    console.warn(`[chatSender] message dropped for user ${user.id}: ${result.drop_reason?.message}`);
    return false;
  }

  return true;
}
