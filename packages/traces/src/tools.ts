import { redact } from './redact.js';
import type { ToolCategory } from './vocab.js';

/**
 * The category of a tool call, from the name that an engine gives it. The table has the tools of the three first-class engines. A name that is not in it is `other`, and an MCP tool is `mcp`.
 * The category is the one thing kept at the default detail. The name is kept only at the detail `names` and `full`.
 */
const CATEGORIES: ReadonlyMap<string, ToolCategory> = new Map<string, ToolCategory>([
  ['read', 'read'], ['notebookread', 'read'], ['ls', 'read'], ['list', 'read'], ['cat', 'read'], ['view', 'read'],
  ['write', 'write'], ['create', 'write'], ['notebookwrite', 'write'],
  ['edit', 'edit'], ['multiedit', 'edit'], ['notebookedit', 'edit'], ['apply_patch', 'edit'], ['patch', 'edit'], ['str_replace_editor', 'edit'], ['str_replace', 'edit'],
  ['bash', 'shell'], ['shell', 'shell'], ['exec', 'shell'], ['exec_command', 'shell'], ['local_shell', 'shell'], ['local_shell_call', 'shell'], ['run_command', 'shell'], ['powershell', 'shell'], ['bashoutput', 'shell'], ['killshell', 'shell'],
  ['grep', 'search'], ['glob', 'search'], ['find', 'search'], ['search', 'search'], ['codesearch', 'search'], ['lsp', 'search'],
  ['webfetch', 'web'], ['websearch', 'web'], ['web_search', 'web'], ['web_search_call', 'web'], ['fetch', 'web'],
  ['task', 'task'], ['agent', 'task'], ['subagent', 'task'],
]);

/** The category of a tool by its name. A name that is not text is `other`. */
export function categoryOf(name: unknown): ToolCategory {
  if (typeof name !== 'string') return 'other';
  const lower = name.toLowerCase();
  if (lower.startsWith('mcp__') || lower.startsWith('mcp_')) return 'mcp';
  return CATEGORIES.get(lower) ?? 'other';
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/;
/** A tool name that may be kept: plain characters, 128 at most, and nothing that the redaction pass would change. Any other name is `null`, so a hostile name cannot carry text into a trace. */
/** A home folder inside a name, after a word: `x/Users/bob/y`. The pass leaves it, since it reads a path from its start, so a name that holds one is not kept. */
export const HOME_INSIDE = /[/\\](?:Users|home)[/\\]/i;

export const toolName = (name: unknown): string | null => (typeof name === 'string' && NAME.test(name) && !HOME_INSIDE.test(name) && redact(name).total === 0 ? name : null);
