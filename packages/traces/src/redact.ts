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
 * long run (a `RangeError` at about 5 MiB), so the text is cut into pieces of about 1 MiB, at a space, a line, a quote, a comma, or a semicolon where one stands in the last 64 KiB (and anywhere, when none does). A piece reads on
 * for 4096 characters past its edge and back for 64 before it, and replaces only the matches that start in its own part, so a secret on the edge is found whole by the piece that holds its start, and is never found twice.
 * The private key blocks are cut out by a scan of their own, and the long runs are found by a scan that reads one character at a time. A pass of the whole text therefore never throws for the length of its text.
 * A match longer than 4096 characters that stands on an edge is found in its first 4096 characters only, and the rest of it stays in the text. No shape here is that long, except the value of `password=` and of its kind.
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
const SPACED_NAME = `(?:${WORD}(?: ${WORD}){1,2}(?=[/\\\\]|\\r?\\n|$)|${NAME})`;
const PREFIXED = /\b(?:(?:AKIA|ASIA)[0-9A-Z]{16}\b|gh[pousr]_[A-Za-z0-9]{20,}|(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|[nN][pP][mM]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{16,})/g;
const SLACK_HOOK = /(?:https?:\/\/)?hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi;
/**
 * The user name and the password of a URL, then an at sign and a host. The user may be empty (`redis://:pw@host`) and has 256 characters at most. The password runs to the last at sign within 1,024 characters, so an at sign or a slash in
 * it does not end it. A password that starts with a port and a slash (`localhost:3000/api/users@2x.png`) is a host and a path, not a credential. What follows the at sign must be a host: letters of any alphabet, digits, dots,
 * underscores and dashes, then a port if there is one, then a place where a host ends: a slash, a backslash, a question mark, a hash, a semicolon, a comma (a list of hosts), an ampersand, a bracket, a quote, a space, or the end of the text.
 *
 * This is a scan and not a regular expression, so that its time is in proportion to the length of the text: a regular expression that starts at every `://` reads up to 1,280 characters for each, and a text that is made of `://:a@` takes
 * 20 s at 64 MiB. The scan finds each at sign once, with a host after it (a sorted list), and for each `://` looks only for the last such at sign in the window, by a binary search. The window is counted in UTF-16 units, not in code points.
 */
const HOST_AFTER = /\[|[\p{L}\p{N}._-]+(?::\d{1,5})?(?:[/?#\\;,&)\]"'<>\s]|$)/uy;
const SPACE = /\s/g;

const isUserStop = (code: number, ch: string): boolean => code === 47 || code === 64 || code === 58 || (code <= 32 || code >= 127 ? /\s/.test(ch) : false);

export function cutUrlCredentials(text: string, scope: Scope): { text: string; count: number } {
  const length = text.length;
  let at = text.indexOf('@');
  if (at === -1) return { text, count: 0 };
  // The at signs that have a host after them, in order.
  const good: number[] = [];
  for (; at !== -1; at = text.indexOf('@', at + 1)) {
    HOST_AFTER.lastIndex = at + 1;
    if (HOST_AFTER.test(text)) good.push(at);
  }
  if (good.length === 0) return { text, count: 0 };
  const parts: string[] = [];
  let last = 0, count = 0, delta = 0, reach = scope.limit, from = 0, space = -1;
  const spaceFrom = (position: number): number => {
    if (space < position) { SPACE.lastIndex = position; const found = SPACE.exec(text); space = found === null ? Number.POSITIVE_INFINITY : found.index; }
    return space;
  };
  for (let found = text.indexOf('://', from); found !== -1; found = text.indexOf('://', from)) {
    from = found + 1;
    const start = found + 3;
    let end = start;
    while (end < length && end - start <= 256 && !isUserStop(text.charCodeAt(end), text.charAt(end))) end += 1;
    if (end >= length || end - start > 256 || text.charCodeAt(end) !== 58) continue;
    const password = end + 1;
    let digits = 0;
    while (digits < 6 && text.charCodeAt(password + digits) >= 48 && text.charCodeAt(password + digits) <= 57) digits += 1;
    if (digits >= 1 && digits <= 5 && text.charCodeAt(password + digits) === 47) continue;
    const limit = Math.min(password + 1024, spaceFrom(password) - 1);
    // The last at sign with a host after it, at or before the limit.
    let low = 0, high = good.length - 1, found_ = -1;
    while (low <= high) { const middle = (low + high) >> 1; if ((good[middle] as number) <= limit) { found_ = middle; low = middle + 1; } else high = middle - 1; }
    if (found_ === -1 || (good[found_] as number) < password) continue;
    const close = good[found_] as number;
    from = Math.max(from, close - 2);
    if (start < scope.start || start >= scope.limit) continue;
    parts.push(text.slice(last, start), `${MARKER}@`);
    last = close + 1;
    count += 1;
    delta += MARKER.length + 1 - (close + 1 - start);
    reach = Math.max(reach, close + 1);
  }
  scope.limit = reach + delta;
  if (count === 0) return { text, count: 0 };
  parts.push(text.slice(last));
  return { text: parts.join(''), count };
}
const KEYS = '(?:password|passwd|secret|token|api[_-]?key|apikey|authorization|access[_-]?key)';
const KEY_DOUBLE = new RegExp(`(?<![A-Za-z])(${KEYS}["']?\\s*[:=]\\s*")(?!\\[redacted\\]")[^"\\n]+(")`, 'gi');
const KEY_SINGLE = new RegExp(`(?<![A-Za-z])(${KEYS}["']?\\s*[:=]\\s*')(?!\\[redacted\\]')[^'\\n]+(')`, 'gi');
/** `Authorization` takes the scheme word and the token: `Basic dXNl...`, `Token abc...`, or any other scheme that is followed by a token of 8 characters or more. */
const KEY_AUTHORIZATION = /(?<![A-Za-z])(authorization["']?\s*[:=]\s*)(?!\[redacted\])(?:[A-Za-z][A-Za-z0-9_-]*[ \t]+(?=[^\s"',;&}\]]{8,}))?[^\s"',;&}\]]+/gi;
const KEY_VALUE = /(?<![A-Za-z])((?:password|passwd|secret|token|api[_-]?key|apikey|authorization|access[_-]?key)["']?\s*[:=]\s*["']?)(?!\[redacted\])([^\s"',;&}\]]+)/gi;
const SSN = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g;
const AWS_SECRET = /(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+=]{0,39}[A-Z])(?=[A-Za-z0-9/+=]{0,39}[a-z])(?=[A-Za-z0-9/+=]{0,39}[0-9])(?=[A-Za-z0-9/+=]{0,39}[/+])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g;
/** An email: its last label starts with a letter and is not the name of an asset file, so `users@2x.png`, `pkg@1.2.3` and `lodash@4.17.21` are not emails. */
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+(?!(?:png|jpe?g|gif|svg|webp|avif|ico|bmp|tiff?|css|js|mjs|cjs|ts|tsx|jsx|json|map|woff2?|ttf|eot|otf|mp[34]|webm|pdf)(?![A-Za-z0-9-]))[A-Za-z][A-Za-z0-9-]*/g;
const WINDOWS_HOME = new RegExp(`(?<!\\w)[A-Za-z]:(?:\\\\{1,2}|/)Users(?:\\\\{1,2}|/)${SPACED_NAME}`, 'g');
const WSL_SHARE = new RegExp(String.raw`(?<![\w\\])\\\\wsl(?:\$|\.localhost)\\[^\\\s]+\\home\\${SPACED_NAME}`, 'g');
const WSL_HOME = new RegExp(`(?<![\\w.~-])/mnt/[a-z]/Users/${SPACED_NAME}`, 'g');
const UNIX_HOME = new RegExp(`(?<![\\w.~-])/(?:Users|home)/(?!Shared(?!\\w))${SPACED_NAME}`, 'g');
const ROOT_HOME = /(?<![\w.~-])\/root(?=\/)/g;
const ENCODED_HOME = /(?<![\w.~-])%2[Ff](?:Users|home)%2[Ff][^%\s&"'<>]+/g;
const ESCAPED_HOME = new RegExp(`(?<![\\w.~-])\\\\/(?:Users|home)\\\\/[^${NAME_END}]+`, 'g');
const PHONE = /(?<![\w.+-])(?:(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?\d{3,4}[ .-]\d{3,4}|\d{2,4}[ .-]\d{3,4}[ .-]\d{3,4})(?![\w-]|\.\d)|\+\d{8,15}(?![\w-]))/g;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The part of a piece that belongs to it: a match that starts before `start` was the job of the piece before, and a match that starts at `limit` or later is left for the next piece. A match that starts before it and ends after it is made whole, and the limit moves to its end. */
interface Scope { start: number; limit: number }

/** Replaces every match of a pattern that starts inside the scope with the marker, and gives the new text and the number of matches. */
function swap(text: string, pattern: RegExp, marker: string | ((...groups: string[]) => string), scope: Scope): { text: string; count: number } {
  let count = 0, delta = 0, reach = scope.limit;
  const out = text.replace(pattern, (...groups: string[]) => {
    const all = groups[0] as string;
    const offset = groups[groups.length - 2] as unknown as number;
    if (offset < scope.start || offset >= scope.limit) return all;
    const replacement = typeof marker === 'string' ? marker : marker(...groups);
    count += 1;
    delta += replacement.length - all.length;
    reach = Math.max(reach, offset + all.length);
    return replacement;
  });
  scope.limit = reach + delta;
  return { text: out, count };
}

/** The size of a piece of text for the regular expressions, and how far back from its end a place to cut it is looked for. */
const PIECE = 1024 * 1024;
const SEARCH = 64 * 1024;
/** How far past the end of a piece a match that starts in it may reach. */
const OVERLAP = 4096;
/** How many characters of the piece before a piece reads, so that a look behind (the `://` before a user name) sees what stands before the edge. */
const CONTEXT = 64;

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

const isBreak = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13 || code === 34 || code === 39 || code === 44 || code === 59;

/** Where the piece that starts at `from` ends: at a space, a line, a quote, a comma, or a semicolon in the last 64 KiB of about 1 MiB, and at 1 MiB when there is none. */
function pieceEnd(text: string, from: number): number {
  const end = from + PIECE;
  if (end >= text.length) return text.length;
  for (let index = end; index > end - SEARCH; index -= 1) if (isBreak(text.charCodeAt(index - 1))) return index;
  return end;
}

/**
 * Runs a work function over a text of any length, one piece at a time. A piece reads on into the next 4096 characters, so that a match that stands on the edge is made whole, and the next piece starts where that match ends.
 * The work function replaces only the matches that start inside the scope of its piece.
 */
function each(input: string, work: (piece: string, scope: Scope) => string): string {
  const out: string[] = [];
  let from = 0;
  while (from < input.length) {
    const end = pieceEnd(input, from);
    const before = Math.min(from, CONTEXT);
    if (end >= input.length) { out.push(work(input.slice(from - before), { start: before, limit: Infinity }).slice(before)); break; }
    const sliceEnd = Math.min(input.length, end + OVERLAP);
    const scope: Scope = { start: before, limit: end - from + before };
    const done = work(input.slice(from - before, sliceEnd), scope);
    out.push(done.slice(before, scope.limit));
    from = sliceEnd - (done.length - scope.limit);
  }
  return out.join('');
}

/** The pass. It gives the new text, the count of each kind, and the total. Text that holds nothing to hide comes back unchanged. */
export function redact(text: string, options: RedactOptions = {}): Redacted {
  let token = 0, email = 0, homePath = 0, phone = 0;
  const keys = cutKeys(text);
  token += keys.count;
  // The tokens with a known prefix first, so that a signed web token is one token, and then the long runs, found in the whole text so that a run is one run.
  const prefixed = each(keys.text, (piece, scope) => {
    let current = piece;
    const mark = (pattern: RegExp, marker: string | ((...groups: string[]) => string)): void => { const done = swap(current, pattern, marker, scope); current = done.text; token += done.count; };
    mark(SLACK_HOOK, MARKER);
    mark(BEARER, MARKER);
    { const done = cutUrlCredentials(current, scope); current = done.text; token += done.count; }
    mark(KEY_DOUBLE, (_all, key, close) => `${key}${MARKER}${close}`);
    mark(KEY_SINGLE, (_all, key, close) => `${key}${MARKER}${close}`);
    mark(KEY_AUTHORIZATION, (_all, key) => `${key}${MARKER}`);
    mark(KEY_VALUE, (_all, key) => `${key}${MARKER}`);
    mark(PREFIXED, MARKER);
    mark(SSN, MARKER);
    mark(AWS_SECRET, MARKER);
    return current;
  });
  const runs = cutRuns(prefixed);
  token += runs.count;
  const homes = (options.homes ?? []).filter((home): home is string => typeof home === 'string' && home.length >= MIN_HOME_LENGTH);
  const rest = each(runs.text, (piece, scope) => {
    let current = piece;
    const step = (pattern: RegExp, marker: string): number => {
      const done = swap(current, pattern, marker, scope);
      current = done.text;
      return done.count;
    };
    email += step(EMAIL, MARKER);
    for (const home of homes) homePath += step(new RegExp(`(?<![\\w.~-])${escapeRegExp(home)}(?=$|[\\s/\\\\"'\`<>|,;:)\\]}])`, 'g'), HOME);
    homePath += step(WSL_SHARE, HOME);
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
