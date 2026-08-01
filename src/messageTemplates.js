// Default message text used when a streamer hasn't customized theirs.
// {clip_url} is the only supported placeholder for now — kept simple on
// purpose so this doesn't turn into a templating language to maintain.
export const DEFAULT_CHAT_TEMPLATE = "🔥 Chat's popping off! Clip: {clip_url}";
export const DEFAULT_DISCORD_TEMPLATE = "Chat popped off — here's the clip.";

export const MAX_TEMPLATE_LENGTH = 300;

export function renderTemplate(template, { clipUrl }) {
  const safeTemplate = (template || '').slice(0, MAX_TEMPLATE_LENGTH);
  return safeTemplate.replaceAll('{clip_url}', clipUrl);
}
