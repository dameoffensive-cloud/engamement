import { SpikeDetector } from '../spikeDetector.js';
import { youtubeFetchAs, primeYoutubeToken } from './tenantAuth.js';
import { sendYoutubeChatMessage } from './chatSender.js';

/**
 * YouTube has no equivalent of Twitch's EventSub push events, so this is a
 * polling-based lifecycle manager instead of a persistent connection:
 *
 *   not live → poll liveBroadcasts.list every 60s until one shows up
 *   live     → poll liveChatMessages.list on whatever interval YouTube's
 *              API tells us to (part of its response), feeding each new
 *              message into a SpikeDetector just like the Twitch side
 *   spike    → build a timestamp deep-link into the broadcast (YouTube has
 *              no API to create a real trimmed clip — see README) and hand
 *              it back to tenantManager the same shape a Twitch clip has
 *
 * One monitor runs per Ultra user who has linked YouTube. This is a bigger
 * surface than the Twitch side and hasn't been live-tested against a real
 * broadcast yet — treat the first real run of this like the Twitch EventSub
 * debugging earlier in this project: watch the logs, expect to iterate.
 */

const OFFLINE_POLL_MS = 60 * 1000;
const MIN_CHAT_POLL_MS = 4000;
const ERROR_BACKOFF_MS = 30 * 1000;

// userId -> { stopped, timer, detector, liveChatId, videoId, actualStartTimeMs, nextPageToken }
const runningMonitors = new Map();

export function startYoutubeMonitor(user, { sensitivityKey, onSpike }) {
  if (runningMonitors.has(user.id)) return;
  primeYoutubeToken(user);

  const state = {
    stopped: false,
    timer: null,
    detector: null,
    liveChatId: null,
    videoId: null,
    actualStartTimeMs: null,
    nextPageToken: undefined,
  };
  runningMonitors.set(user.id, state);

  console.log(`[youtube/liveMonitor] starting monitor for user ${user.id}`);
  checkForActiveBroadcast(user, state, { sensitivityKey, onSpike });
}

export function stopYoutubeMonitor(userId) {
  const state = runningMonitors.get(userId);
  if (!state) return;
  state.stopped = true;
  if (state.timer) clearTimeout(state.timer);
  runningMonitors.delete(userId);
  console.log(`[youtube/liveMonitor] stopped monitor for user ${userId}`);
}

async function checkForActiveBroadcast(user, state, opts) {
  if (state.stopped) return;

  try {
    const res = await youtubeFetchAs(
      user,
      'https://www.googleapis.com/youtube/v3/liveBroadcasts?part=snippet&broadcastStatus=active&broadcastType=all&mine=true'
    );
    if (!res.ok) throw new Error(`liveBroadcasts.list failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const broadcast = data.items?.[0];

    if (!broadcast || !broadcast.snippet?.liveChatId) {
      // Not live right now — check again in a minute. This is the normal
      // resting state for most of the time a streamer is offline.
      state.timer = setTimeout(() => checkForActiveBroadcast(user, state, opts), OFFLINE_POLL_MS);
      return;
    }

    state.videoId = broadcast.id;
    state.liveChatId = broadcast.snippet.liveChatId;
    state.actualStartTimeMs = (await getActualStartTime(user, broadcast.id)) ?? Date.now();
    state.nextPageToken = undefined;
    state.detector = new SpikeDetector({
      sensitivityKey: opts.sensitivityKey,
      onSpike: (info) => handleYoutubeSpike(user, state, info, opts.onSpike),
    });

    console.log(`[youtube/liveMonitor] user ${user.id} is live on YouTube (video ${state.videoId}), watching chat`);
    pollLiveChat(user, state, opts);
  } catch (err) {
    console.error(`[youtube/liveMonitor] error checking broadcast for user ${user.id}:`, err.message);
    state.timer = setTimeout(() => checkForActiveBroadcast(user, state, opts), ERROR_BACKOFF_MS);
  }
}

async function getActualStartTime(user, videoId) {
  const res = await youtubeFetchAs(user, `https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${videoId}`);
  if (!res.ok) return null;
  const data = await res.json();
  const iso = data.items?.[0]?.liveStreamingDetails?.actualStartTime;
  return iso ? new Date(iso).getTime() : null;
}

async function pollLiveChat(user, state, opts) {
  if (state.stopped) return;

  try {
    const url = new URL('https://www.googleapis.com/youtube/v3/liveChat/messages');
    url.searchParams.set('liveChatId', state.liveChatId);
    url.searchParams.set('part', 'snippet,authorDetails');
    if (state.nextPageToken) url.searchParams.set('pageToken', state.nextPageToken);

    const res = await youtubeFetchAs(user, url.toString());

    if (!res.ok) {
      if (res.status === 403 || res.status === 404) {
        // Chat's gone — broadcast most likely ended. Go back to checking
        // for a new one instead of erroring forever.
        console.log(`[youtube/liveMonitor] user ${user.id} live chat unavailable, returning to offline polling`);
        state.timer = setTimeout(() => checkForActiveBroadcast(user, state, opts), OFFLINE_POLL_MS);
        return;
      }
      throw new Error(`liveChatMessages.list failed (${res.status}): ${await res.text()}`);
    }

    const data = await res.json();
    state.nextPageToken = data.nextPageToken;

    for (const item of data.items || []) {
      const kind = classifyYoutubeEvent(item.snippet?.type);
      if (kind) state.detector.record(kind);
    }

    // YouTube tells us how soon we're allowed to poll again — respect it
    // (with a floor) rather than hammering the API on a fixed interval.
    const interval = Math.max(data.pollingIntervalMillis || MIN_CHAT_POLL_MS, MIN_CHAT_POLL_MS);
    state.timer = setTimeout(() => pollLiveChat(user, state, opts), interval);
  } catch (err) {
    console.error(`[youtube/liveMonitor] error polling chat for user ${user.id}:`, err.message);
    state.timer = setTimeout(() => pollLiveChat(user, state, opts), ERROR_BACKOFF_MS);
  }
}

function classifyYoutubeEvent(type) {
  switch (type) {
    case 'textMessageEvent':
      return 'message';
    case 'superChatEvent':
    case 'superStickerEvent':
      return 'cheer'; // paid, high-intent — weighted like a Twitch cheer
    case 'newSponsorEvent':
    case 'memberMilestoneChatEvent':
      return 'subscribe';
    default:
      return null; // deleted messages, mod actions, etc. — ignore
  }
}

/**
 * Builds the timestamp deep-link (YouTube has no API to create a real
 * trimmed clip — see README's "what's not built yet" section) and hands
 * control back to tenantManager in the same shape createClipFor() returns
 * for Twitch, plus a postToYoutubeChat closure it can call generically.
 */
async function handleYoutubeSpike(user, state, spikeInfo, onSpike) {
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - state.actualStartTimeMs) / 1000));
  const url = `https://www.youtube.com/watch?v=${state.videoId}&t=${elapsedSeconds}s`;

  onSpike({
    ...spikeInfo,
    result: { url, title: undefined, thumbnailUrl: undefined },
    postToYoutubeChat: (message) => sendYoutubeChatMessage(user, state.liveChatId, message),
  });
}
