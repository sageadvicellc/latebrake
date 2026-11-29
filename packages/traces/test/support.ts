// Helpers for the tests of traces: the recorded-style engine logs, the identity values that no output may hold, and a walk over every string of a value.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Reads a fixture. The tests run from `dist`, so the path goes back to the source folder. */
export const fixture = (name: string): string => fs.readFileSync(fileURLToPath(new URL(`../../../../packages/traces/test/fixtures/${name}`, import.meta.url)), 'utf8');

/**
 * The identity values that the fixture logs hold in identity fields, and that no importer may copy: the account and organization ids, the email, the home folder, the machine name, the ids of the engine's own session,
 * the creator ids, the project, the slug, the plan, and the limit. They are all fake.
 */
export const IDENTITY_VALUES: readonly string[] = [
  '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', 'fixture.person@example.invalid', '/Users/fixture-user', 'fixture-user', 'fixture-host.local',
  'cc-fixture-session-0001', 'cx-fixture-thread-0001', 'ses_fixture0001', 'user-fixture-0001', 'acct-fixture-0001', 'proj-fixture-0001', 'fixture-slug-person', 'fixture-plan', 'fixture-limit', 'America/New_York',
];

/** Every string in a value, keys and values, at any depth. */
export function allStrings(value: unknown, into: string[] = []): string[] {
  if (typeof value === 'string') into.push(value);
  else if (Array.isArray(value)) for (const item of value) allStrings(item, into);
  else if (typeof value === 'object' && value !== null) for (const [key, item] of Object.entries(value)) { into.push(key); allStrings(item, into); }
  return into;
}

/** The identity values that a value holds anywhere in its strings. An empty list means the value is clean. */
export const identityIn = (value: unknown): string[] => {
  const strings = allStrings(value);
  return IDENTITY_VALUES.filter(identity => strings.some(text => text.includes(identity)));
};
