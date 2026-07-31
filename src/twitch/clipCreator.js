import { twitchFetchAs } from './tenantAuth.js';

const CREATE_CLIP_URL = 'https://api.twitch.tv/helix/clips';
const GET_CLIPS_URL = 'https://api.twitch.tv/helix/clips';
const POLL_INTERVAL_MS = 2000;
const MAX_POLL_ATTEMPTS = 15;

export async function createClipFor(user) {
  const createRes = await twitchFetchAs(user, `${CREATE_CLIP_URL}?broadcaster_id=${user.twitch_user_id}`, {
    method: 'POST',
  });

  if (!createRes.ok) {
    throw new Error(`Create Clip failed (${createRes.status}): ${await createRes.text()}`);
  }

  const createData = await createRes.json();
  const clipId = createData.data?.[0]?.id;
  const editUrl = createData.data?.[0]?.edit_url;
  if (!clipId) throw new Error('Create Clip response had no clip id');

  const clip = await pollForClip(user, clipId);
  return {
    id: clipId,
    url: clip?.url || editUrl?.replace('/edit', '') || `https://clips.twitch.tv/${clipId}`,
    thumbnailUrl: clip?.thumbnail_url,
    title: clip?.title,
  };
}

async function pollForClip(user, clipId) {
  for (let i = 0; i < MAX_POLL_ATTEMPTS; i++) {
    const res = await twitchFetchAs(user, `${GET_CLIPS_URL}?id=${clipId}`);
    if (res.ok) {
      const data = await res.json();
      if (data.data?.[0]) return data.data[0];
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  console.warn(`[clipCreator] clip ${clipId} for user ${user.id} did not finish processing in time`);
  return null;
}
