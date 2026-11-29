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

- The header holds the ids (engine, harness, session, run), the route (`A`, `B`, or `C`), and the feeds that filled the trace. Both feeds of Codex are recorded.
- A **call** event is one model call: the model, the tokens (input, output, cache read, cache write, reasoning), the start and the end (milliseconds since the epoch), the outcome, the size of the prompt and of the reply, and the count of redacted parts. It holds no text.
- A **tool** event is one tool call: its category, and its name and the size of its input and output when the detail allows them.
- A **reaction** event is a reaction of the person to one call: the call, the emoji or `null`, and the time. It holds nothing else.
- A **text** line holds one text: the event it belongs to, its role (`prompt`, `reply`, `tool_input`, `tool_output`), the text, `cut`, and the count of redacted parts.
- The number of an event is its place in the file, counted from 1. Calls, tools, and reactions share one count. A call is read as `call: <number>`.
- A call is written once. The engine's own id for a call is never stored: the store keeps a hash of it (`write`), so the same call given twice is one call, and importing a log again writes nothing new. A call that is already there is not updated: a call that was still running when it was first read stays as it was read.
- Never stored: a total, a rate, an engine's own id, or any identity field.

## Required capture, and gaps

Every call holds the prompt, the response, the model, the input and output tokens, the cache tokens where the engine reports them, the start and the end, the outcome, and the engine, harness, session, and run ids (a call view carries the ids of its trace). A figure that a source does not give is `{ known: false, gap: <reason> }`, never a zero, an empty text, or a guess. The reasons are a closed set:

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

### Made at read time

`tokensPerSecond` is the output tokens over the seconds between the start and the end. A call view carries it, and it is stored nowhere. A gap gives the reason of the missing figure (output, then start, then end), and a span of zero or less is `no_duration`. Totals are sums that are known only when every call has the figure. A trace gives totals and one row for each model. A run gives one row for each engine and model, and never adds the tokens of two engines into one figure. The rate of a total is the summed output over the summed time, which assumes the calls ran one after the other.

## The importers

Each takes the text of an engine's own log and gives calls and tool calls (`CallInput`, `ToolInput`). They supply no id of Latebrake: the caller of `feed.record` gives the engine, harness, session, and run ids. They read only the keys they name. No identity key is named, so none is copied. A line that is not JSON, not a record, or over 4 MiB is counted as malformed. A log over 64 MiB is refused with the reason `too_large`. The options `toolDetail` and `captureText` stop an importer from reading what the person turned off, and the store applies the same settings again.

The fixtures in `test/fixtures/` are synthetic. They are built from the tables of the capture check (workbench issue 701), which name the fields and not the exact shape of a line. They were not recorded from a run. See "Not verified".

- **Claude Code** (`~/.claude/projects/<project>/<session>.jsonl`). A call is the group of `assistant` lines that share one message id. The prompt is the last message of the person before it. The outcome comes from `stop_reason`: `end_turn`, `stop_sequence`, `tool_use`, and `pause_turn` are `completed`, `max_tokens` is `truncated`, `refusal` and an API error message are `failed`. An API error keeps no text. Reads: `user.message.content`, `api-request` (`requestId`, `timestamp`), `assistant` (`requestId`, `timestamp`, `isApiErrorMessage`, `message.{id, model, content, stop_reason, usage}`).
- **Codex** (rollout plus the `--json` stream). The rollout has no outcome, so the stream gives it. The stream is joined only when its `thread_id` is the `session_meta` id of the rollout, and its nth turn is the nth turn of the rollout. A stream of another thread leaves the outcome `malformed` and is not recorded as a feed. A stream with fewer turns leaves `not_in_feed`, and a turn with no end is `not_finished`. A call is one `token_usage_record`. The last call of a turn takes the outcome of the turn. Any call that another call follows in the same turn has `completed`. A turn that the engine aborted is `cancelled`. The text of a stream error is not kept. The rollout times each item, so a call starts where the turn started (or where the call before it ended) and ends with its last reply item.
- **OpenCode** (`opencode export`). A call is one assistant message, and its prompt is the message it answers (`parentID`). The outcome comes from `error` (a failed call, or `cancelled` for an abort) and from `finish`. OpenCode counts reasoning tokens inside `output` and reports 0 for `reasoning`. The importer has no tokenizer, so it does not turn the reasoning text into a count: a call with a reasoning part and a reported 0 has `reasoning` as the gap `lumped_in_output` and `reasoningChars` as the length of that text. A call with no reasoning part and a reported 0 has a real 0. A count above 0 is kept. The reasoning text is never read into a trace.

### Tool calls

The detail is a setting: `categories` (the default) keeps the category of each call (`read`, `write`, `edit`, `shell`, `search`, `web`, `task`, `mcp`, `other`). `names` adds the name of the tool. `full` adds the arguments and the output, in the text file. A name is kept only when it is plain (at most 128 characters) and the redaction pass leaves it as it is. The table of categories covers the tools of the three first-class engines, and any other name is `other`. With text capture off no text of any role is written, so a tool call at `full` keeps its name and no text.

## Redaction

One pass runs over every string before it is written (`redact`). It replaces, and never refuses:

- a home folder path, with `~`: `/Users/<name>/x`, `/home/<name>/x`, `C:\Users\<name>\x`, and the home folders that the core gives (`homes`). `/Users/Shared` is not a home folder;
- an email address, a phone number, and a token-shaped string, with `[redacted]`. The token shapes are those of the secret scan of `packages/gauge-manifest` (a private key block, an access key id, a token with a known prefix, a signed web token, and a long mixed run of 32 or more characters), and a test holds the two in step.

The count of each kind is recorded with the call (and with the tool call), and a trace read gives the total. A second pass finds nothing. A text is redacted whole and then cut at 256 KiB on a character edge, so a token at the cut is gone whole. The text of a record is first limited to 16 MiB. An id of a record (engine, harness, session, run) that looks like a secret is not replaced: the record is refused with `GAUGE_TRACE_SECRET_FOUND`. A model name that is not plain, or that looks like a secret, is stored as a gap (`malformed`).

Known limits, stated plainly. A pattern pass cannot find a name or an address in free text, a secret with no shape, a secret that is split or encoded, or a seven-digit local phone number. It does not replace a UUID or an IP address. A phone pattern may also match a number grouped with spaces, such as `234 567 890`. The engine's own log still holds the raw text.

## Reactions and keystones

- The reaction menu is data: `REACTION_MENU` has the four emotions in order, `☺️` good, `😫` bad, `🤬` angry, and `😵‍💫` confused. A label carries no instruction, and Latebrake gives no emoji a command. The full picker takes any one emoji (`isEmoji`): a pictograph with its modifiers and joiners, a flag, or a keycap, and nothing else. An emoji with a text form and an emoji form is stored in one form.
- `person.react({ trace, call, emoji })` adds a reaction event for one model call. The same emoji again adds nothing. A change adds a new event, and `person.removeReaction` adds an event with no emoji. The latest event of a call counts, and `reactionEvents` says how many it has.
- The first reaction pins the trace: it is a keystone. Removing the reaction does not unpin it. A keystone stays until the person calls `unpin` or deletes it, and `expire` never removes it. The keystone caps are 500 traces and 256 MiB. A reaction that would pass them is refused with `GAUGE_TRACE_STORE_FULL`, with the reason `keystones` or `keystone_bytes`, and the trace stays unpinned.
- `listKeystones({ emoji?, run?, session?, engine? })` lists the pinned traces with the latest reaction of each reacted call.
- **A Gauge cannot react for the person.** The object that `store.gauge(access)` gives holds six read calls and nothing else, and a test pins the list of its keys. The reaction is recorded from the person's click: the shell calls `person.react`. A Gauge may show `REACTION_MENU`.

## Retention and caps

- Retention defaults to 30 days and is set from 1 to 365 (`person.setRetention`). A value outside the range is refused with the reason `retention`. Setting it purges nothing by itself.
- `expire()` removes each trace whose last event is more than the period old, and never a pinned one. The core runs it. A trace exactly as old as the period stays. The plan and approval that a shorter period needs before it purges are the Core API's, and are not built here.
- The carried caps are settings (`caps`): 8 MiB or 200,000 events for a trace file, 64 MiB for the text file of a trace, 1 GiB for the store, 2,000 groups (runs), 20,000 traces, and the keystone caps. A record is written whole or not at all: a record that would pass a cap is refused with `GAUGE_TRACE_STORE_FULL` and the name of the cap as the reason. A full store runs retention first, and refuses only when that frees too little.
- Settings: `enabled` (off until the person turns it on), `retentionDays`, `toolDetail`, and `captureText` (on by default, as the spec answers). While tracing is off, `feed.record` writes nothing and says `off: true`, and reads still read what is stored, so a person can still delete it.
- The person can delete the text of one trace or of all of them (`deleteText`), delete a trace, and clear the store. Deleted text reads as the gap `text_deleted`, and the facts stay.

## Who reads what

`person` reads everything, text included, and does every act. `gauge(access)` takes the engines that the Gauge lists and a `check(permission, engine)` that the core's one enforcement point answers (`checkPermission` of `packages/core-api`).

| call | needs |
|---|---|
| `listTraces`, `readTrace`, `readRun`, `listKeystones`, `status` | `traces.facts` for the engine of each trace |
| `readText` | `traces.facts` and `traces.text` for the engine of the trace |

- The facts permission and the text permission are checked for each engine at each call, so a revoke takes effect at once. The reader pairs them itself: text without facts is `GAUGE_GRANT_MISSING` with the reason `facts_required`.
- A Gauge with no readable engine gets `GAUGE_GRANT_MISSING`, with the reason that the check gave (a reason outside the closed set is dropped), or `engine_not_listed` for a Gauge that lists none. A grant check that throws, or answers with anything but an answer, is a refusal.
- A trace, or a run, of an engine that the Gauge may not read is `GAUGE_TRACE_UNKNOWN`, the same answer as for one that does not exist.
- A facts view holds the size of a text and never the text. `full` tool text is text.
- Lists take `limit` (1 to 200, default 50) and a `cursor`. They sort newest first by the last event, then by id. A cursor is the last item of a page, so a trace that expires between two pages is skipped and nothing repeats. A cursor is not tied to a query.

## Errors

| code | when |
|---|---|
| `GAUGE_GRANT_MISSING` | a read without the grant (an existing code) |
| `GAUGE_TRACE_INVALID` | a malformed record or request. The reason is one of `INVALID_REASONS` |
| `GAUGE_TRACE_UNKNOWN` | no trace, or none that the Gauge may read |
| `GAUGE_TRACE_SECRET_FOUND` | an id of a record looks like a secret |
| `GAUGE_TRACE_STORE_FULL` | a cap. The reason is one of `CAP_NAMES` |

## Not built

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
