/**
 * What the full reaction picker may store. One emoji, as one grapheme: a pictograph with an optional emoji form selector and skin tone, joined by zero width joiners; a flag (two regional indicators, or a tag sequence);
 * or a keycap. Nothing else: no letter, no space, no control character, and no second emoji. A reaction holds the emoji and the time and no note, so this is the one free value it has, and it is kept short.
 */
const PICTOGRAPH = '\\p{Extended_Pictographic}(?:\\uFE0F|\\p{Emoji_Modifier})?';
const EMOJI = new RegExp(`^(?:\\p{Regional_Indicator}{2}|[#*0-9]\\uFE0F?\\u20E3|${PICTOGRAPH}(?:\\u200D${PICTOGRAPH})*(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?)$`, 'u');
/** The longest emoji, in UTF-16 units: a family with skin tones is 25, and a tag flag is 14. */
const MAX_EMOJI_LENGTH = 32;

/** True when the value is one emoji. */
export function isEmoji(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_EMOJI_LENGTH && EMOJI.test(value);
}

const TEXT_FORM = /^\p{Emoji}$/u;
const EMOJI_FORM = /^\p{Emoji_Presentation}$/u;

/**
 * Gives an emoji one form. A single character that has a text form and an emoji form (the smiling face) is stored with the emoji form selector, so the same face counts once, whether the picker sent the selector or not.
 * Any longer emoji is kept as it is, since a joiner sequence needs its own selectors.
 */
export function normalizeEmoji(emoji: string): string {
  const bare = emoji.replace(/️$/u, '');
  const points = [...bare];
  if (points.length === 1 && TEXT_FORM.test(bare) && !EMOJI_FORM.test(bare) && !/^[#*0-9]$/u.test(bare)) return `${bare}️`;
  return emoji;
}
