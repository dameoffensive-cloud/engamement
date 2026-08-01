import { youtubeFetchAs } from './tenantAuth.js';

/** Posts a plain text message into a YouTube live chat, as the authorized user. */
export async function sendYoutubeChatMessage(user, liveChatId, messageText) {
  const res = await youtubeFetchAs(user, 'https://www.googleapis.com/youtube/v3/liveChat/messages?part=snippet', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      snippet: {
        liveChatId,
        type: 'textMessageEvent',
        textMessageDetails: { messageText },
      },
    }),
  });

  if (!res.ok) {
    console.warn(`[youtube/chatSender] failed to send message for user ${user.id} (${res.status}): ${await res.text()}`);
    return false;
  }
  return true;
}
