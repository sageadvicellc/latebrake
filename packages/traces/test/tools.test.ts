// The category of a tool call, from the name that an engine gives it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryOf, toolName } from '../src/tools.js';

test('the tools of the three first-class engines fall in the right category, whatever the case of the name', () => {
  const expected: Record<string, string> = {
    Read: 'read', read: 'read', LS: 'read', Write: 'write', write: 'write', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', apply_patch: 'edit',
    Bash: 'shell', bash: 'shell', shell: 'shell', exec_command: 'shell', local_shell_call: 'shell', Grep: 'search', Glob: 'search', grep: 'search',
    WebFetch: 'web', WebSearch: 'web', webfetch: 'web', web_search_call: 'web', Task: 'task', Agent: 'task', task: 'task',
  };
  for (const [name, category] of Object.entries(expected)) assert.equal(categoryOf(name), category, name);
});

test('an MCP tool is mcp, and a name that is not in the table, or not text, is other', () => {
  assert.equal(categoryOf('mcp__fixture_server__lookup'), 'mcp');
  assert.equal(categoryOf('MCP_thing'), 'mcp');
  for (const name of ['TodoWrite', 'update_plan', 'something-new', '', '__proto__', 'constructor', 5, null, undefined, {}]) assert.equal(categoryOf(name), 'other', String(name));
});

test('a tool name is kept only when it is plain and short', () => {
  assert.equal(toolName('Read'), 'Read');
  assert.equal(toolName('mcp__fixture_server__lookup'), 'mcp__fixture_server__lookup');
  for (const bad of ['', 'a b', 'a\nb', '‮evil', 'x'.repeat(129), '<script>', 5, null, undefined]) assert.equal(toolName(bad), null, JSON.stringify(bad));
});

test('a tool name that the redaction pass would change is dropped', () => {
  for (const bad of ['mcp__me@example.invalid', 'tool:/home/fixture-owner/x', `sk-${'a'.repeat(24)}`]) assert.equal(toolName(bad), null, bad);
  assert.equal(toolName('mcp__server__lookup'), 'mcp__server__lookup');
});

test('a tool name with a home folder inside it, after a word, is dropped', () => {
  for (const bad of ['x/Users/bob/y', 'tool:/home/bob/x', 'a/home/bob']) assert.equal(toolName(bad), null, bad);
  assert.equal(toolName('org/homepage'), 'org/homepage');
});
