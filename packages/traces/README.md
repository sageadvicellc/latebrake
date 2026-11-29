# traces

The Traces contract (v0.9.1): the shape of a trace, the importers that fill it, the redaction pass, reactions and keystones, retention, and the read calls. It holds the rules that the Rust core will hold on disk, in memory and in TypeScript, so that the Core API, the fake core, and the Tracing Gauge are built against one contract. This README is the contract.

Out of scope here: files on disk and the lease of a writer, the relay feed, the command feed, the router feed, the engine adapter feed, groups as records of their own, the `traces` command, the Core API calls and the client (see "Not built"), the Tracing Gauge, and any export, daemon, or network listener. Nothing here has a socket or a clock of its own.

## The parts

| file | what it holds |
|---|---|
| `src/vocab.ts` | every closed set and every limit, one place |
| `src/known.ts` | `Known<T>`: a figure, or a gap with a reason |
| `src/redact.ts` | the redaction pass |
| `src/model-call.ts` | tokens per second, durations, and totals, made at read time |
| `src/import-claude-code.ts`, `import-codex.ts`, `import-opencode.ts` | the importers, each an allow-list over one engine's own log |
| `src/record.ts` | the check of a record that a feed gives the writer |
| `src/store.ts` | the writer (`feed`), the acts and reads of the person (`person`), the reads of a Gauge (`gauge`), and `expire` |
| `src/reads.ts`, `src/views.ts` | the one reader, and the views it gives |
| `src/reader.ts` | the read calls of a Gauge, and the grants they need |

## A trace

One trace for each session, named `t-<session id>`, grouped by run. It is a header, then events in order, each a JSON line, with the text of calls in a file of its own. `person.rawLines(trace)` gives the lines as a program that reads the files would see them.

- The header holds the ids (engine, harness, session, run), the route (`A`, `B`, or `C`), the feeds that filled the trace, and what the importers dropped (`skippedLines`, `truncatedCalls`, `truncatedTools`). The store keeps the latest value of each feed, where the feed of a record is the engine log when the record holds it (a joined Codex stream is still the log of the engine) and else its feeds in sorted order, and the header holds the sum over the feeds. The calls that the store itself left out for lack of room (see "Retention and caps") are added to the count of the feed: a complete import after a half-written one shows none, and two feeds that both lost lines add up. A hole between two imports of one feed is not shown: only the latest import of a feed speaks for it. Both feeds of Codex are recorded. A reader sees the same three counts in every summary, so a trace that is not whole says so.
- A **call** event is one model call: the model, the tokens (input, output, cache read, cache write, reasoning), the start and the end (milliseconds since the epoch), the outcome, the size of the prompt and of the reply, and the count of redacted parts. It holds no text.
- A **tool** event is one tool call: its category, and its name and the size of its input and output when the detail allows them.
- A **reaction** event is a reaction of the person to one call: the call, the emoji or `null`, and the time. It holds nothing else.
- A **text** line holds one text: the event it belongs to, its role (`prompt`, `reply`, `tool_input`, `tool_output`), the text, `cut`, and the count of redacted parts.
- The number of an event is its place in the file, counted from 1. Calls, tools, and reactions share one count. A call is read as `call: <number>`.
- The engine's own id for a call is never stored: the store keeps a hash of it (`write`). A call that comes again is read field by field.
  - A call is **running** when its end is a gap, or its outcome is the gap `not_finished` or `not_reported`. A gap that is permanent (`not_in_feed`, or an outcome that was not understood) is not running. A running call is replaced by a **newer** copy: one in which no field that grows is smaller (its end is the same or later, its output tokens are not fewer, and its prompt and its response are not smaller in the bytes that are stored, after redaction and cut) and at least one is larger. A copy that is the same in all of these is a tie: it fills the gaps of the stored call and replaces nothing. The copy takes the place of the stored call as a whole, the call keeps its number, its text is replaced, the age is refreshed, and the answer counts it as `updated`. A Claude Code reply read in part and then whole, an OpenCode message in flight and then done, and a Codex rollout that was cut and then is complete all come out that way. A copy that is not newer is read as a complete call is (below): what differs is `conflicting`, and nothing is written.
  - Any other call is never replaced. A known field of the stored call stays, and a gap that the new copy knows is filled in place (`updated`). Two known values that differ are `conflicting`: nothing of that call is written, and the answer does not call it a duplicate. A copy with nothing to add is a `duplicate`. The same key twice in one record is `conflicting` for the second.
  - The tokens of an updated call are frozen as the other parts of it are.
- The answer of `record` counts `written`, `duplicates`, `updated`, `conflicting`, `skippedDeleted`, `orphanTools` (a tool call whose call is nowhere: it is skipped, never written as a tool call of no call), `truncatedCalls` and `truncatedTools` (what the store left out for lack of room), and `skippedLines` (what the importer lost: a record with no calls writes nothing and still says it). It also says `tombstoneLost: true` on the records of a trace after tombstones of it were dropped, until a record writes something: that record says it once more, and then it is not said again. A record that writes nothing and has no trace before it makes no trace, and names none (`trace: null`). A refusal of a list names the place of the first item that is wrong (`index`).
- Never stored: a total, a rate, an engine's own id, or any identity field.

## Required capture, and gaps

Every call holds the prompt, the response, the model, the input and output tokens, the cache tokens where the engine reports them, the start and the end, the outcome, and the engine, harness, session, and run ids (a call view carries the ids of its trace). A figure that a source does not give is `{ known: false, gap: <reason> }`, never a zero, an empty text, or a guess. A prompt or a reply that was cut by the line cap of an importer, or that may have lost a line to it, is the gap `malformed`, never a known text. The reasons are a closed set:

| reason | meaning |
|---|---|
| `not_in_feed` | the feed that was read has no such field (the Codex rollout has no outcome) |
| `not_reported` | the engine has the field and gave no value |
| `malformed` | the field is there with a value that cannot be used |
| `lumped_in_output` | the engine counts it inside another figure (OpenCode reasoning tokens) |
| `text_off`, `text_deleted` | the person turned text off, or deleted it |
| `not_finished` | the call has no end yet |
| `no_duration` | no span of time for a rate |
| `partial` | a total over calls in which the gaps differ |

First-output time is optional, so it is a number or `null`, and not a gap.

Inferred outcomes. Two outcomes are inferred and not read: a Codex call that another call follows in the same turn is `completed`, because the engine went on, and a Claude Code call that stops with `tool_use` is `completed`, because the stop is the engine asking for a tool. No field says which outcomes were inferred.

### Made at read time

`tokensPerSecond` is the output tokens over the seconds between the start and the end. A call view carries it, and it is stored nowhere. A gap gives the reason of the missing figure (output, then start, then end), and a span of zero or less is `no_duration`. Totals are sums that are known only when every call has the figure. A trace gives totals and one row for each model. A run gives one row for each engine and model, and never adds the tokens of two engines into one figure. The rate of a total is the summed output over the summed time, which assumes the calls ran one after the other.

## The importers

Each takes the text of an engine's own log and gives calls and tool calls (`CallInput`, `ToolInput`). They supply no id of Latebrake: the caller of `feed.record` gives the engine, harness, session, and run ids. They read only the keys they name. No identity key is named, so none is copied. A line that is not JSON, not a record, or over 4 MiB is counted as skipped and kept in its place in the list as a lost line, and so is every line past the most that an importer reads. A lost line makes a gap where it stood, and only there: a lost line before the first line of a call may have been the start of its reply, so the response of that call is the gap `malformed`. The kind of a lost line is read from its first 4 KiB, as a key (`"type":"user"` with its quotes bare, so a text inside a string does not count): a line with a type that is not `user` leaves the prompt known, and a line of the person, or a line with no type key to be found (not JSON, not a record, or a type that is further in than 4 KiB), makes the prompt the gap `malformed` too; a lost line inside the lines of one reply, or at the end of the log, may have held a part of the reply, so the response of that call is the gap `malformed`; and a lost line before a prompt of the person may have been the end of the reply before it. A Codex rollout poisons only the call that the lost line fell in: a line lost where no turn is open, or in a turn that has no call yet, is the start of the next call, and a line lost after the last call of a turn, before the turn ends, is the end of that call. A call far from any lost line keeps its text. A log over 64 MiB is refused with the reason `too_large`. A record holds at most 10,000 calls and 100,000 tool calls, and its lines must fit the byte cap of a trace (8 MiB, less 16 KiB for its header and for reactions). The importer keeps the newest window that fits: calls are taken from the newest back, each with its tool calls, until the budget is spent, and the newest call is always kept with as many of its newest tool calls as fit. `truncatedCalls` and `truncatedTools` say how many were left out. A long log is therefore written, and not refused for its size. The store does the same again for the room that the trace has left (below), so a session that merely grew is never refused. The budget counts the lines of facts only: the text file has its own cap (64 MiB), and a log with very large texts can still pass it and be refused with `text_bytes`. The importers keep to the limits of the store: a time outside 0 to the last moment of year 9999, and an id longer than 256 characters, are a gap or a counted skip, so one bad value never refuses the whole record. The options `toolDetail` and `captureText` stop an importer from reading what the person turned off, and the store applies the same settings again.

The fixtures in `test/fixtures/` are synthetic. They are built from the tables of the capture check (workbench issue 701), which name the fields and not the exact shape of a line. They were not recorded from a run. See "Not verified".

- **Claude Code** (`~/.claude/projects/<project>/<session>.jsonl`). A call is the group of `assistant` lines that share one message id. The usage is merged field by field, and a count keeps its last good value (a later line with a bad or a missing count erases nothing). The end time is the latest time of any line. The prompt is the last message of the person before it. A line marked `isSidechain` (a helper of the engine) never sets or replaces the prompt of the main chain: a helper call carries the prompt of its own side chain, or the gap `not_in_feed`. The outcome comes from `stop_reason`: `end_turn`, `stop_sequence`, `tool_use`, and `pause_turn` are `completed`, `max_tokens` is `truncated`, `refusal` and an API error message are `failed`. An API error keeps no text. Reads: `user.message.content`, `api-request` (`requestId`, `timestamp`), `assistant` (`requestId`, `timestamp`, `isApiErrorMessage`, `message.{id, model, content, stop_reason, usage}`).
- **Codex** (rollout plus the `--json` stream). The rollout has no outcome, so the stream gives it. The stream is joined only when its `thread_id` is the `session_meta` id of the rollout and it has as many turns as the rollout; then its nth turn is the nth turn of the rollout. A stream of another thread, a shorter stream, and a longer one leave every outcome `malformed` and are not recorded as a feed. A turn with no end is `not_finished`. A rollout that was cut after the prompt gives the response the gap `not_in_feed`, and not an empty text. The unreadable lines of the stream are counted with those of the rollout. A call is one `token_usage_record`. The last call of a turn takes the outcome of the turn. Any call that another call follows in the same turn has `completed`. A turn that the engine aborted is `cancelled`. The text of a stream error is not kept. The rollout times each item, so a call starts where the turn started (or where the call before it ended) and ends with its last reply item.
- **OpenCode** (`opencode export`). A call is one assistant message, and its prompt is the message it answers (`parentID`). A parent that is not known when the reply is read, or no parent, gives the gap `not_in_feed`: the importer never takes the last message of the person. The outcome comes from `error` (a failed call, or `cancelled` for an abort) and from `finish`. OpenCode counts reasoning tokens inside `output` and reports 0 for `reasoning`. The importer has no tokenizer, so it does not turn the reasoning text into a count: a call with a reasoning part and a reported 0 has `reasoning` as the gap `lumped_in_output` and `reasoningChars` as the length of that text. A call with no reasoning part and a reported 0 has a real 0. A count above 0 is kept. The reasoning text is never read into a trace.

### Tool calls

The detail is a setting: `categories` (the default) keeps the category of each call (`read`, `write`, `edit`, `shell`, `search`, `web`, `task`, `mcp`, `other`). `names` adds the name of the tool. `full` adds the arguments and the output, in the text file. A name is kept only when it is plain (at most 128 characters) and the redaction pass leaves it as it is. The table of categories covers the tools of the three first-class engines, and any other name is `other`. With text capture off no text of any role is written, so a tool call at `full` keeps its name and no text.

## Redaction

One pass runs over every string before it is written (`redact`). It replaces, and never refuses:

- a home folder path, with `~`: `/Users/<name>/x`, `/home/<name>/x`, `/root/x`, `/mnt/c/Users/<name>/x`, `C:\Users\<name>\x`, the same paths URL-encoded (`%2FUsers%2Fx`) and JSON-escaped (`\/Users\/x`), and the home folders that the core gives (`homes`). A name of up to three words with a space (`/Users/Jane Doe/x`) is read to the next separator. `/Users/Shared` is not a home folder;
- an email address, and a phone number, with `[redacted]`. An address whose last label is the name of an asset file (`users@2x.png`) or starts with a digit (`pkg@1.2.3`) is not an email. A home path is also found when a name has a space and ends the line (`cd /Users/Jane Doe`), and in a WSL share (`\\wsl$\Ubuntu\home\bob\x`);
- a token-shaped string, with `[redacted]`: a private key block of any kind (a PGP block too), an access key id, a token with a known prefix (`ghp_`, `sk-`, `xox`, `npm_` in any case, `AIza`, `glpat-`), a signed web token, a `Bearer` token, a Slack hook, a credential in a URL (`scheme://user:pass@host`, the user name too, which may be empty (`redis://:pw@host`) and has 256 characters at most; the password may hold an `@` or a `/`, up to 1,024 characters, and a host must follow the last `@`: letters of any alphabet, digits, dots, underscores and dashes, a port, a list of hosts with commas, and then a slash, a backslash, a question mark, a hash, a semicolon, an ampersand, a bracket, a quote, a space, or the end; a password that starts with a port and a slash is a host and a path: `http://localhost:3000/api/users@2x.png` is left as it is), the value of a key named `password`, `passwd`, `secret`, `token`, `api_key`, `apikey`, `authorization`, or `access_key` (a quoted value runs to its closing quote, spaces included; `Authorization` takes the scheme word and the token, `Basic dXNl...`), an AWS-style secret (40 characters with a `/` or a `+`, and a lower-case letter, an upper-case letter, and a digit), a US social security number, and a long run of `A-Za-z0-9_+=-`: a run of 32 or more with a lower-case letter, an upper-case letter, and a digit; a run of 32 or more lower-case hex digits (a full commit sha is one); or a run of 64 or more that is mostly letters and digits, whatever its case. A short sha, a 12-digit id, a date, and a line of dashes are not.

The token shapes of the manifest scan (`packages/gauge-manifest`) are all in the pass, and a test holds the two in step. The count of each kind is recorded with the call (and with the tool call), and a trace read gives the total. A second pass finds nothing. A text is redacted whole and then cut at 256 KiB on a character edge, so a token at the cut is gone whole. The text of one field is first limited to 16 MiB. The pass never throws for the length of a text: it cuts the text into pieces of about 1 MiB at a space, a line, a quote, a comma, or a semicolon (anywhere, when none stands in the last 64 KiB), lets each piece read 4096 characters past its edge and 64 back, so that a secret on an edge is found whole, cuts the key blocks and the long runs by a scan of its own, and a failure of the pass is a refusal `GAUGE_TRACE_INVALID` that names the call. A fault of the store that is not a failure of the pass is a refusal `GAUGE_TRACE_INTERNAL`, and nothing is written. The redaction pass can be replaced only through a seam for tests (`createTraceStoreWithSeams`, not exported by the index); the public options have none. Only a size failure (`RangeError`) or a pattern failure (`SyntaxError`) of the pass is a failure of the pass. An id of a record (engine, harness, session, run) that looks like a secret is not replaced: the record is refused with `GAUGE_TRACE_SECRET_FOUND`. A model name or a tool name that the pass would change, or that holds a home folder after a word (`x/Users/bob/y`), is dropped: the model is the gap `malformed`, and the tool name is `null`.

Known limits, stated plainly. A pattern pass cannot find a name or an address in free text; a bare ten-digit or seven-digit phone number; a UUID or an IP address; a secret with no shape, or one that is split or encoded; or a look-alike Unicode form of any shape above. A phone pattern may match a number grouped with spaces, such as `234 567 890`. A name with a space in a home path is read only up to three words. A match of more than 4096 characters that stands on the edge of a piece is found in its first 4096 characters only (the value of a `password=` of that length). The engine's own log still holds the raw text.

## Reactions and keystones

- The reaction menu is data: `REACTION_MENU` has the four emotions in order, `☺️` good, `😫` bad, `🤬` angry, and `😵‍💫` confused. A label carries no instruction, and Latebrake gives no emoji a command. The full picker takes any one emoji (`isEmoji`): a pictograph with its modifiers and joiners, a flag, or a keycap, and nothing else. An emoji with a text form and an emoji form is stored in one form.
- `person.react({ trace, call, emoji })` adds a reaction event for one model call. The same emoji again adds nothing. A change adds a new event, and `person.removeReaction` adds an event with no emoji. The latest event of a call counts, and `reactionEvents` says how many it has.
- The first reaction pins the trace: it is a keystone. Removing the reaction does not unpin it. The same emoji again after an unpin pins the trace again and writes no event. A keystone stays until the person calls `unpin` or deletes it, and `expire` never removes it. The keystone caps are 500 traces and 256 MiB. A reaction that would pass them is refused with `GAUGE_TRACE_STORE_FULL`, with the reason `keystones` or `keystone_bytes`, and the trace stays unpinned.
- `listKeystones({ emoji?, run?, session?, engine? })` lists the pinned traces with the latest reaction of each reacted call.
- **A Gauge cannot react for the person.** The object that `store.gauge(access)` gives holds six read calls and nothing else, and a test pins the list of its keys. The reaction is recorded from the person's click: the shell calls `person.react`. A Gauge may show `REACTION_MENU`.

## Retention and caps

- Retention defaults to 30 days and is set from 1 to 365 (`person.setRetention`). A value outside the range is refused with the reason `retention`. Setting it purges nothing by itself.
- `expire()` removes each trace whose last write or reaction is more than the period old, counted by the clock of the store (`writtenAt`) and never by a time in an engine log, and never a pinned one. A log that is 45 days old lives 30 days from its import. Every time that gives an event its time is held to five minutes after the clock at the most (a record holds no time below 0), so a time in the year 9999 sorts no later than that and does not keep a trace; the times of the call itself (`startedAt`, `endedAt`) stay as the engine gave them. A record that writes nothing new does not restart the age, and a reaction does. So does an unpin of a pinned trace: a keystone that is unpinned after 100 days gets a fresh retention (30 days by default) from the day of the unpin, and is not lost at once. An unpin of a trace that was not pinned changes nothing. The core runs `expire`. A trace exactly as old as the period stays. The plan and approval that a shorter period needs before it purges are the Core API's, and are not built here.
- The carried caps are settings (`caps`): 8 MiB or 200,000 events for a trace file, 64 MiB for the text file of a trace, 1 GiB for the store, 2,000 groups (runs), 20,000 traces, and the keystone caps. A record is written whole or not at all: a record that would pass a cap is refused with `GAUGE_TRACE_STORE_FULL` and the name of the cap as the reason. A full store runs retention first, and refuses only when that frees too little.
- Settings: `enabled` (off until the person turns it on), `retentionDays`, `toolDetail`, and `captureText` (on by default, as the spec answers). While tracing is off, `feed.record` writes nothing and says `off: true` with no trace id, and reads still read what is stored, so a person can still delete it.
- The person can delete the text of one trace or of all of them (`deleteText`), delete a trace, and clear the store. Deleted text reads as the gap `text_deleted`, and the facts stay, also when the log is imported again.
- A delete and a clear are sticky. Each leaves a tombstone, the write ids of what was deleted, kept by engine and trace id (6,000,000 write ids in all, enough for a full store of the smallest events: the oldest trace's tombstones go first, and one trace over the cap keeps its newest ids). A delete and a clear say how many ids they had to drop (`tombstonesDropped`) and name the traces that lost some (`tombstonesDroppedTraces`, 20 at most). A trace that is buried again keeps the newest of its ids. The memory of the tombstones is 8 bytes for each write id (48 MB at the default of 6,000,000), and a lookup keeps a sorted copy of up to 8 traces, which is at most 8 bytes for each event of those traces (1.6 MB for a trace of 200,000 events). A log written again writes nothing for those calls and for the tool calls of those calls: the answer counts them as `skippedDeleted`. A new call of the same session is written. Expiry leaves no tombstone, so a log of a trace that expired is written again.
- **A trace that grew is not refused.** A record is written for the room that the trace has left, in four rooms: the file of facts of the trace, its file of text, the byte cap of the store (after retention has made what room it can), and its events. A text is made (redacted and cut) when the window reaches its call, newest first, so a call that is left out never has one. A prompt that the calls of one turn repeat is stored once for each call, not once for the turn: sharing it would change what a delete, a redaction count, and a read of one call mean, so the window counts the bytes instead. the updates of calls that are stored take their room first, and then the newest of the new calls and tool calls that fit (a call and its tool calls, one after another, from the newest back), with 16 KiB of the byte cap and 2 KiB for the header kept free. What did not fit is counted in the answer (`truncatedCalls`, `truncatedTools`). The header counts the real gap of the trace: the calls and tool calls of the log of the engine that are not stored, and none that are. The cap of events is read the same way. A trace that is full takes no more new calls: the person sees that in the header, and the count of what was left out grows. Only a cap on the text file, the store, the traces, the runs, or the keystones refuses a record (`GAUGE_TRACE_STORE_FULL`).
- A write that is refused changes nothing, also when the store is full. A write is built whole before the trace is changed, and any fault of the store while it is built or made is `GAUGE_TRACE_INTERNAL` with the reason `calls`, `tools`, or `write`, with nothing written or changed. A full store runs retention only when the write is going to be made.

## Who reads what

`person` reads everything, text included, and does every act. `gauge(access)` takes the engines that the Gauge lists and a `check(permission, engine)` that the core's one enforcement point answers (`checkPermission` of `packages/core-api`).

| call | needs |
|---|---|
| `listTraces`, `readTrace`, `readRun`, `listKeystones`, `status` | `traces.facts` for the engine of each trace |
| `readText` | `traces.facts` and `traces.text` for the engine of the trace |

- The facts permission and the text permission are checked for each engine at each call, so a revoke takes effect at once. The reader pairs them itself: text without facts is `GAUGE_GRANT_MISSING` with the reason `facts_required`.
- A Gauge with no readable engine gets `GAUGE_GRANT_MISSING`, with the reason that the check gave (a reason outside the closed set is dropped), or `engine_not_listed` for a Gauge that lists none. A grant check that throws, or answers with anything but an answer, is a refusal.
- A trace, or a run, of an engine that the Gauge may not read is `GAUGE_TRACE_UNKNOWN`, the same answer as for one that does not exist.
- A facts view holds the size of a text and never the text. `full` tool text is text. Every object and list in a view is frozen, so a Gauge cannot change what it was given or what the store holds.
- A `readTrace` answer holds every call and every tool call of the trace, and each tool call twice (in its call and in `tools`). It is not paged. A trace of 5,000 calls and 5,000 tool calls is about 5.7 MB of JSON. The caps by default hold a trace of 8 MiB of facts. With the caps raised to hold 100,000 calls and 100,000 tool calls (measured with a plain call and a tool call at the detail `categories`), the answer is about 114 MB and is made in about 0.3 s (277 ms measured). A Gauge that needs less reads the list, which gives one summary for each trace.
- Lists take `limit` (1 to 200, default 50) and a `cursor`. They sort newest first by the last event, then by id. A cursor is the last item of a page, so a trace that expires between two pages is skipped and nothing repeats. A cursor is not tied to a query.

## Errors

| code | when |
|---|---|
| `GAUGE_GRANT_MISSING` | a read without the grant (an existing code) |
| `GAUGE_TRACE_INVALID` | a malformed record or request. The reason is one of `INVALID_REASONS` |
| `GAUGE_TRACE_UNKNOWN` | no trace, or none that the Gauge may read |
| `GAUGE_TRACE_SECRET_FOUND` | an id of a record looks like a secret |
| `GAUGE_TRACE_STORE_FULL` | a cap. The reason is one of `CAP_NAMES` |
| `GAUGE_TRACE_INTERNAL` | a fault of the store on one record that is not a failure of the pass. It names the part and the place. Nothing was written |

## Not built

- Duplicate Claude Code lines and repeated Codex `token_count` records: no live log has shown them, so the importers do not look for them. This is unverified.
- A cursor that skips a trace that gets a new event between two pages.
- The reasons of a failed grant check, and a log of the failures. They need the Core API.

- Files on disk, and the lease of one writer for each trace. A trace file's header changes when a feed joins in this version, and the disk format must decide how.
- The relay feed (record the envelope and never `Delivery.text`), the command feed, the engine adapter feed, and the router feed.
- Groups as records with a label, and the order "age never removes a trace with a running session". `expire` has no view of sessions.
- The Core API calls, the client, the wire names, and the golden files. `packages/core-api` will carry the reads and the person's acts over the seam, with the plans and approvals that a shorter retention, a delete, and a clear need.
- The importers read a log that the caller gives as text. Which folders may be read, and the person's pick of folders, are not built.
- The `traces` command, the Tracing Gauge, and the first-run card.

## Not verified

- No importer was run against a recorded log. The fixtures follow the field tables of the capture check. The shapes of the Codex tool items and of the OpenCode tool parts, and the splitting of one Claude Code reply over several lines, were not seen in a live log (the capture check ran no multi-tool turn and no failed call for Claude Code and Codex).

## Tests

`npm run test:traces`. The fixture tests are the capture check: a log of each engine goes through its importer and the store, and every required field must come out, no identity field may come out, and pasted personal data must be redacted and counted.
