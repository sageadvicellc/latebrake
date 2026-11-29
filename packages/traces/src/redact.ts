/**
 * The redaction pass. One pass runs over every string before it is written to a trace, and it never refuses: it replaces the known shapes and counts them, so the trace says how much it hides.
 *
 * - A home folder path loses its home folder, which becomes `~`: `/Users/<name>/x` and `/home/<name>/x` become `~/x`, and `C:\Users\<name>\x` becomes `~\x`. The home folders that the core gives (`homes`) are hidden the same way.
 * - An email address, a phone number, and a token-shaped string become `[redacted]`.
 *
 * The token shapes are those of the secret scan of `packages/gauge-manifest` (a private key block, an access key id, a token with a known prefix, a signed web token, and a long mixed run), and a test holds the two in step.
 * The pass finds shapes. It cannot find a name, an address, or a secret with no shape inside free text, and it says so: the engine's own log still holds the raw text.
 *
 * Every pattern is linear in the length of the text: the quantifiers are bounded, or each match starts at the edge of its run, so a long hostile text cannot stall the core. A regular expression of the engine also throws on a very
 * long run (a `RangeError` at about 5 MiB), so the text is cut into pieces of about 1 MiB at a line or a space (and anywhere, when 64 KiB hold none), the private key blocks are cut out by a scan of their own, and the long runs are found by
 * a scan that reads one character at a time. A pass of the whole text therefore never throws for the length of its text.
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
/** One word of a folder name, and a name of up to three words that a separator follows (`Jane Doe/`), which is read before the one-word name so that a space does not end a name early. */
const WORD = `[^${NAME_END}]+`;
const SPACED_NAME = `(?:${WORD}(?: ${WORD}){1,2}(?=[/\\\\])|${NAME})`;
const PREFIXED = /\b(?:(?:AKIA|ASIA)[0-9A-Z]{16}\b|gh[pousr]_[A-Za-z0-9]{20,}|(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|[nN][pP][mM]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,})/g;
const SLACK_HOOK = /(?:https?:\/\/)?hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi;
const URL_CREDENTIAL = /(?<=:\/\/)[^\s/@:]+:[^\s/@]+@/g;
const KEY_VALUE = /(?<![A-Za-z])((?:password|passwd|secret|token|api[_-]?key|apikey|authorization|access[_-]?key)["']?\s*[:=]\s*["']?)(?!\[redacted\])([^\s"',;&}\]]+)/gi;
const SSN = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g;
const AWS_SECRET = /(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+=]{0,39}\/)(?=[A-Za-z0-9/+=]{0,39}\+)[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const WINDOWS_HOME = new RegExp(`(?<!\\w)[A-Za-z]:(?:\\\\{1,2}|/)Users(?:\\\\{1,2}|/)${SPACED_NAME}`, 'g');
const WSL_HOME = new RegExp(`(?<![\\w.~-])/mnt/[a-z]/Users/${SPACED_NAME}`, 'g');
const UNIX_HOME = new RegExp(`(?<![\\w.~-])/(?:Users|home)/(?!Shared(?!\\w))${SPACED_NAME}`, 'g');
const ROOT_HOME = /(?<![\w.~-])\/root(?=\/)/g;
const ENCODED_HOME = /(?<![\w.~-])%2[Ff](?:Users|home)%2[Ff][^%\s&"'<>]+/g;
const ESCAPED_HOME = new RegExp(`(?<![\\w.~-])\\\\/(?:Users|home)\\\\/[^${NAME_END}]+`, 'g');
const PHONE = /(?<![\w.+-])(?:(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?\d{3,4}[ .-]\d{3,4}|\d{2,4}[ .-]\d{3,4}[ .-]\d{3,4})(?![\w-]|\.\d)|\+\d{8,15}(?![\w-]))/g;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces every match of a pattern with the marker and gives the new text and the number of matches. */
function swap(text: string, pattern: RegExp, marker: string | ((...groups: string[]) => string)): { text: string; count: number } {
  let count = 0;
  const out = text.replace(pattern, (...groups: string[]) => {
    count += 1;
    return typeof marker === 'string' ? marker : marker(...groups);
  });
  return { text: out, count };
}

/** The size of a piece of text for the regular expressions, and how far back from its end a place to cut it is looked for. */
const PIECE = 1024 * 1024;
const SEARCH = 64 * 1024;

/** Cuts the private key blocks out of a text, by a scan: `-----BEGIN <words with PRIVATE KEY>-----` to its `-----END` line, or to the end of the text when there is none. */
function cutKeys(text: string): { text: string; count: number } {
  const parts: string[] = [];
  let from = 0, count = 0, start = text.indexOf('-----BEGIN ');
  while (start !== -1) {
    const headEnd = text.indexOf('-----', start + 11);
    const header = headEnd === -1 || headEnd - start > 120 ? '' : text.slice(start + 11, headEnd);
    if (!/^[A-Z ]*PRIVATE KEY[A-Z ]*$/.test(header)) {
      start = text.indexOf('-----BEGIN ', start + 11);
      continue;
    }
    const mark = `-----END ${header}-----`;
    const at = text.indexOf(mark, headEnd + 5);
    parts.push(text.slice(from, start), MARKER);
    count += 1;
    from = at === -1 ? text.length : at + mark.length;
    start = text.indexOf('-----BEGIN ', from);
  }
  parts.push(text.slice(from));
  return { text: parts.join(''), count };
}

const isRunChar = (code: number): boolean => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 43 || code === 61 || code === 45;

/** Replaces the long runs of the characters `A-Za-z0-9_+=-` that have a lower-case letter, an upper-case letter, and a digit, as the secret scan of the manifest does. One character at a time, so no length can overflow it. */
function cutRuns(text: string): { text: string; count: number } {
  const parts: string[] = [];
  let from = 0, count = 0, at = 0;
  const length = text.length;
  while (at < length) {
    if (!isRunChar(text.charCodeAt(at))) { at += 1; continue; }
    const start = at;
    let lower = false, upper = false, digit = false, notHex = false, letters = 0;
    while (at < length) {
      const code = text.charCodeAt(at);
      if (!isRunChar(code)) break;
      if (code >= 97 && code <= 122) { lower = true; letters += 1; if (code > 102) notHex = true; } else if (code >= 65 && code <= 90) { upper = true; notHex = true; letters += 1; } else if (code >= 48 && code <= 57) { digit = true; letters += 1; } else notHex = true;
      at += 1;
    }
    const size = at - start;
    // A run of 32 or more with a lower-case letter, an upper-case letter, and a digit; a run of 32 or more of lower-case hex digits; or a run of 64 or more that is mostly letters and digits, whatever its case.
    if ((size >= 32 && lower && upper && digit) || (size >= 32 && !notHex) || (size >= 64 && letters * 2 >= size)) {
      parts.push(text.slice(from, start), MARKER);
      from = at;
      count += 1;
    }
  }
  parts.push(text.slice(from));
  return { text: parts.join(''), count };
}

/** Cuts a text into pieces of about 1 MiB, at a line feed or a space where one is found in the last 64 KiB, and anywhere otherwise. */
function pieces(text: string): string[] {
  if (text.length <= PIECE) return [text];
  const out: string[] = [];
  let from = 0;
  while (from < text.length) {
    let end = Math.min(from + PIECE, text.length);
    if (end < text.length) {
      let cut = -1;
      for (let index = end; index > end - SEARCH && cut === -1; index -= 1) if (text.charCodeAt(index - 1) === 10) cut = index;
      for (let index = end; index > end - SEARCH && cut === -1; index -= 1) { const code = text.charCodeAt(index - 1); if (code === 32 || code === 9 || code === 13) cut = index; }
      if (cut !== -1) end = cut;
    }
    out.push(text.slice(from, end));
    from = end;
  }
  return out;
}

/** The pass. It gives the new text, the count of each kind, and the total. Text that holds nothing to hide comes back unchanged. */
export function redact(text: string, options: RedactOptions = {}): Redacted {
  let token = 0, email = 0, homePath = 0, phone = 0;
  const each = (input: string, work: (piece: string) => string): string => pieces(input).map(work).join('');
  const swapIn = (piece: string, pattern: RegExp, marker: string | ((...groups: string[]) => string)): { text: string; count: number } => swap(piece, pattern, marker);
  const keys = cutKeys(text);
  token += keys.count;
  // The tokens with a known prefix first, so that a signed web token is one token, and then the long runs, found in the whole text so that a run is one run.
  const prefixed = each(keys.text, piece => {
    let current = piece;
    const mark = (pattern: RegExp, marker: string | ((...groups: string[]) => string)): void => { const done = swapIn(current, pattern, marker); current = done.text; token += done.count; };
    mark(SLACK_HOOK, MARKER);
    mark(BEARER, MARKER);
    mark(URL_CREDENTIAL, `${MARKER}@`);
    mark(KEY_VALUE, (_all, key) => `${key}${MARKER}`);
    mark(PREFIXED, MARKER);
    mark(SSN, MARKER);
    mark(AWS_SECRET, MARKER);
    return current;
  });
  const runs = cutRuns(prefixed);
  token += runs.count;
  const homes = (options.homes ?? []).filter((home): home is string => typeof home === 'string' && home.length >= MIN_HOME_LENGTH);
  const rest = each(runs.text, piece => {
    let current = piece;
    const step = (pattern: RegExp, marker: string): number => {
      const done = swapIn(current, pattern, marker);
      current = done.text;
      return done.count;
    };
    email += step(EMAIL, MARKER);
    for (const home of homes) homePath += step(new RegExp(`(?<![\\w.~-])${escapeRegExp(home)}(?=$|[\\s/\\\\"'\`<>|,;:)\\]}])`, 'g'), HOME);
    homePath += step(WSL_HOME, HOME);
    homePath += step(WINDOWS_HOME, HOME);
    homePath += step(UNIX_HOME, HOME);
    homePath += step(ENCODED_HOME, HOME);
    homePath += step(ESCAPED_HOME, HOME);
    homePath += step(ROOT_HOME, HOME);
    phone += step(PHONE, MARKER);
    return current;
  });
  const counts: RedactionCounts = Object.freeze({ homePath, email, phone, token });
  return Object.freeze({ text: rest, counts, total: homePath + email + phone + token });
}
