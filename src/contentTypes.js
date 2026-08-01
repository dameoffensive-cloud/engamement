// A simplified version of the classification taxonomy from the Content
// Funnel spec (section 3.3.1) — kept here as plain data with no bot/AI
// involvement. Streamers tag clips manually from the dashboard for now;
// this is intentionally the smallest useful slice of that larger spec, and
// the `value` strings double as what a future auto-suggestion feature would
// write into the same `clips.content_type` column.
export const CONTENT_TYPES = [
  { value: '', label: 'Uncategorized' },
  { value: 'short', label: 'Short / Meme' },
  { value: 'reaction', label: 'Reaction' },
  { value: 'longform_seed', label: 'Long-form seed' },
  { value: 'highlight', label: 'Highlight / Skill moment' },
  { value: 'recurring_bit', label: 'Recurring bit' },
];

export function contentTypeLabel(value) {
  return CONTENT_TYPES.find((t) => t.value === value)?.label || 'Uncategorized';
}
