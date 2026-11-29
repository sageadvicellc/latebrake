/**
 * The redaction pass. One pass runs over every string before it is written to a trace, and it never refuses: it replaces the known shapes and counts them, so the trace says how much it hides.
 *
 * - A home folder path loses its home folder, which becomes `~`: `/Users/<name>/x` and `/home/<name>/x` become `~/x`, and `C:\Users\<name>\x` becomes `~\x`. The home folders that the core gives (`homes`) are hidden the same way.
 * - An email address, a phone number, and a token-shaped string become `[redacted]`.
 *
 * The token shapes are those of the secret scan of `packages/gauge-manifest` (a private key block, an access key id, a token with a known prefix, a signed web token, and a long mixed run), and a test holds the two in step.
 * The pass finds shapes. It cannot find a name, an address, or a secret with no shape inside free text, and it says so: the engine's own log still holds the raw text.
 *
 * Every pattern is linear in the length of the text: the quantifiers are bounded, or each match starts at the edge of its run, so a long hostile text cannot stall the core.
 */

export interface RedactionCounts {
  readonly homePath: number;
  readonly email: number;
  readonly phone: number;
  readonly token: number;
}

export interface Redacted {
  readonly text: string;
  readonly counts: RedactionCounts;
  /** The sum of the counts: how many parts of the text were replaced. */
  readonly total: number;
}

export interface RedactOptions {
  /** The home folders of this computer, as full paths, that the core knows. Each is replaced by `~` where it stands as a folder. A value shorter than 5 characters is ignored. */
  readonly homes?: readonly string[] | undefined;
}

export const NO_REDACTIONS: RedactionCounts = Object.freeze({ homePath: 0, email: 0, phone: 0, token: 0 });

/** Adds two counts. The result is frozen. */
export const addCounts = (left: RedactionCounts, right: RedactionCounts): RedactionCounts =>
  Object.freeze({ homePath: left.homePath + right.homePath, email: left.email + right.email, phone: left.phone + right.phone, token: left.token + right.token });

const MARKER = '[redacted]';
const HOME = '~';
const MIN_HOME_LENGTH = 5;

/** The characters that end a name in a path, and a trailing dot cannot end it, so a full stop after a path is not eaten. */
const NAME_END = '\\s/\\\\"\'`<>|:*?,;()\\[\\]{}';
const NAME = `[^${NAME_END}]*[^${NAME_END}.]`;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const PREFIXED = /\b(?:(?:AKIA|ASIA)[0-9A-Z]{16}\b|gh[pousr]_[A-Za-z0-9]{20,}|(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g;
const LONG_RUN = /[A-Za-z0-9_+=-]{32,}/g;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const WINDOWS_HOME = new RegExp(`(?<!\\w)[A-Za-z]:(?:\\\\{1,2}|/)Users(?:\\\\{1,2}|/)${NAME}`, 'g');
const UNIX_HOME = new RegExp(`(?<![\\w.~-])/(?:Users|home)/(?!Shared(?!\\w))${NAME}`, 'g');
const PHONE = /(?<![\w.+-])(?:(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?\d{3,4}[ .-]\d{3,4}|\d{2,4}[ .-]\d{3,4}[ .-]\d{3,4})(?![\w-]|\.\d)|\+\d{8,15}(?![\w-]))/g;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces every match of a pattern with the marker and gives the new text and the number of matches. */
function swap(text: string, pattern: RegExp, marker: string, keep?: (match: string) => boolean): { text: string; count: number } {
  let count = 0;
  const out = text.replace(pattern, match => {
    if (keep?.(match) === true) return match;
    count += 1;
    return marker;
  });
  return { text: out, count };
}

/** The pass. It gives the new text, the count of each kind, and the total. Text that holds nothing to hide comes back unchanged. */
export function redact(text: string, options: RedactOptions = {}): Redacted {
  let current = text;
  let token = 0, email = 0, homePath = 0, phone = 0;
  const step = (pattern: RegExp, marker: string, keep?: (match: string) => boolean): number => {
    const done = swap(current, pattern, marker, keep);
    current = done.text;
    return done.count;
  };
  token += step(PRIVATE_KEY, MARKER);
  token += step(PREFIXED, MARKER);
  token += step(LONG_RUN, MARKER, run => !(/[a-z]/.test(run) && /[A-Z]/.test(run) && /[0-9]/.test(run)));
  email += step(EMAIL, MARKER);
  for (const home of options.homes ?? []) {
    if (typeof home !== 'string' || home.length < MIN_HOME_LENGTH) continue;
    homePath += step(new RegExp(`(?<![\\w.~-])${escapeRegExp(home)}(?=$|[\\s/\\\\"'\`<>|,;:)\\]}])`, 'g'), HOME);
  }
  homePath += step(WINDOWS_HOME, HOME);
  homePath += step(UNIX_HOME, HOME);
  phone += step(PHONE, MARKER);
  const counts: RedactionCounts = Object.freeze({ homePath, email, phone, token });
  return Object.freeze({ text: current, counts, total: homePath + email + phone + token });
}
