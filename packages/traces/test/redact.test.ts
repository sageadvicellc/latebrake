// The redaction pass: home paths become `~`, and email addresses, phone numbers, and token-shaped strings become `[redacted]`. Every replacement is counted. Test values are fake, and the token shapes are built at run time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_REDACTIONS, addCounts, cutUrlCredentials, redact } from '../src/redact.js';
import { looksLikeSecret } from '../../gauge-manifest/src/secrets.js';

const run = (text: string) => redact(text);

test('a text with nothing to hide comes back as it was, with no count', () => {
  const result = run('Reply with the single word: ok. Version 0.166.0 at 2026-11-29 12:00, 912450 tokens.');
  assert.equal(result.text, 'Reply with the single word: ok. Version 0.166.0 at 2026-11-29 12:00, 912450 tokens.');
  assert.deepEqual(result.counts, { homePath: 0, email: 0, phone: 0, token: 0 });
  assert.equal(result.total, 0);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.counts), true);
  assert.deepEqual(redact(''), { text: '', counts: NO_REDACTIONS, total: 0 });
});

test('a home folder path loses the home folder and keeps the rest, on macOS, Linux, and Windows', () => {
  assert.equal(run('open /Users/fixture-user/project/src/a.ts now').text, 'open ~/project/src/a.ts now');
  assert.equal(run('open /home/fixture-user/project/a.ts').text, 'open ~/project/a.ts');
  assert.equal(run('at /Users/fixture-user').text, 'at ~');
  assert.equal(run('at "/Users/fixture.user/x"').text, 'at "~/x"');
  assert.equal(run('C:\\Users\\fixture-user\\project\\a.ts').text, '~\\project\\a.ts');
  assert.equal(run('{"p":"C:\\\\Users\\\\fixture-user\\\\a.ts"}').text, '{"p":"~\\\\a.ts"}');
  assert.equal(run('c:/Users/fixture-user/a.ts').text, '~/a.ts');
  assert.equal(run('file:///Users/fixture-user/a.ts').text, 'file://~/a.ts');
  assert.equal(run('see /Users/fixture-user, then /home/other-user.').text, 'see ~, then ~.');
  const many = run('/Users/a1/x /Users/b2/y (/home/c3/z)');
  assert.equal(many.text, '~/x ~/y (~/z)');
  assert.equal(many.counts.homePath, 3);
});

test('a path that is not a home folder is left alone', () => {
  for (const text of ['/usr/local/bin/node', '/Users', '/Users/', '/foo/home/bar', 'a/Users/b', '/Users/Shared/data', '~/project/a.ts', '/var/log/system.log']) assert.equal(run(text).text, text, text);
});

test('the home folders that the core gives are hidden too, and a longer name that starts the same is not', () => {
  const result = redact('in /Volumes/Data/fixture-user/work and /Volumes/Data/fixture-user2/work', { homes: ['/Volumes/Data/fixture-user'] });
  assert.equal(result.text, 'in ~/work and /Volumes/Data/fixture-user2/work');
  assert.equal(result.counts.homePath, 1);
  // A home that is too short, or not text, is ignored, so it cannot damage every text.
  assert.equal(redact('/a/b', { homes: ['/a', '', 5 as unknown as string] }).text, '/a/b');
});

test('an email address becomes a marker, and the count says how many', () => {
  const result = run('mail fixture.person@example.invalid and Other+tag@sub.example.invalid today');
  assert.equal(result.text, 'mail [redacted] and [redacted] today');
  assert.equal(result.counts.email, 2);
  assert.equal(run('not@an-email and @mention and a@b').text, 'not@an-email and @mention and a@b');
});

test('a phone number becomes a marker, in the common written forms', () => {
  for (const phone of ['+1 (555) 010-0199', '(555) 010-0199', '555-010-0199', '555.010.0199', '555 010 0199', '+44 20 7946 0958', '+15550100199', '+1-555-010-0199']) {
    const result = run(`call ${phone} now`);
    assert.equal(result.text, 'call [redacted] now', phone);
    assert.equal(result.counts.phone, 1, phone);
  }
});

test('a number that is not a phone number is left alone', () => {
  for (const text of ['2026-11-29', '2026-11-29T12:00:00Z', '0.166.0', '192.168.100.200', '10.0.0.1', '1700000000000', '912450 and 40211', '1,234,567', 'v1.2.3-beta.4', '12:30:45', '555-0199', 'sha 0123456789abcdef']) {
    assert.equal(run(text).text, text, text);
  }
});

test('every token shape that the manifest scan finds is replaced too, whole', () => {
  const key = '-----BEGIN ' + 'RSA PRIVATE KEY-----\nMIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu\n-----END ' + 'RSA PRIVATE KEY-----';
  const samples: Record<string, string> = {
    github: `gh${'p_'}${'a1B2'.repeat(9)}`,
    github2: `gh${'s_'}${'x'.repeat(24)}`,
    access: `AK${'IA'}ABCDEFGHIJKLMNOP`,
    secretKey: `sk${'-'}${'a'.repeat(24)}`,
    slack: `xo${'xb-'}1234567890-abcdef`,
    jwt: `ey${'J'}${'a'.repeat(10)}.${'b'.repeat(12)}.${'c'.repeat(12)}`,
    longRun: 'Ab1'.repeat(11),
    key,
  };
  for (const [name, sample] of Object.entries(samples)) {
    assert.equal(looksLikeSecret(sample), true, `${name}: the manifest scan finds it`);
    const result = run(`before ${sample} after`);
    assert.equal(result.text, 'before [redacted] after', name);
    assert.equal(result.counts.token, 1, name);
    assert.equal(result.total, 1, name);
  }
});

test('a private key block is cut whole, also when its end line is missing', () => {
  const head = '-----BEGIN ' + 'PRIVATE KEY-----';
  assert.equal(run(`a ${head}\nAAAA\nBBBB\n-----END ` + 'PRIVATE KEY----- z').text, 'a [redacted] z');
  assert.equal(run(`a ${head}\nAAAA\nBBBB`).text, 'a [redacted]');
});

test('a long run that has one case or no digit is not a token', () => {
  for (const text of ['g'.repeat(40), 'A1'.repeat(20), 'abcdefghijklmnopqrstuvwxyzabcdefghijkl', 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKL']) assert.equal(run(text).text, text, text);
});

test('each kind is counted apart, and the total is their sum', () => {
  const token = `sk${'-'}${'z'.repeat(24)}`;
  const result = run(`/Users/fixture-user/a fixture.person@example.invalid +1 (555) 010-0199 ${token} /home/other-user/b`);
  assert.equal(result.text, '~/a [redacted] [redacted] [redacted] ~/b');
  assert.deepEqual(result.counts, { homePath: 2, email: 1, phone: 1, token: 1 });
  assert.equal(result.total, 5);
});

test('a second pass finds nothing more, so a redacted text is stable', () => {
  const once = run(`/Users/fixture-user/a fixture.person@example.invalid +1 (555) 010-0199 sk${'-'}${'z'.repeat(24)}`);
  const twice = run(once.text);
  assert.equal(twice.text, once.text);
  assert.equal(twice.total, 0);
});

test('the counts add up across several texts', () => {
  const sum = addCounts({ homePath: 1, email: 2, phone: 0, token: 3 }, { homePath: 4, email: 0, phone: 5, token: 1 });
  assert.deepEqual(sum, { homePath: 5, email: 2, phone: 5, token: 4 });
  assert.equal(Object.isFrozen(sum), true);
  assert.equal(Object.isFrozen(NO_REDACTIONS), true);
});

test('a hostile text takes time in proportion to its length, so a long input cannot stall the core', () => {
  const inputs = ['a'.repeat(1_000_000), 'a.'.repeat(500_000), '-'.repeat(1_000_000), '1 '.repeat(500_000), '/Users/'.repeat(100_000), 'x@'.repeat(300_000), `${'a'.repeat(500_000)}@`, '-----BEGIN PRIVATE KEY-----'.repeat(40_000)];
  for (const input of inputs) {
    const started = process.hrtime.bigint();
    redact(input);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 2000, `${input.slice(0, 12)} took ${ms} ms`);
  }
});

test('Unicode text, emoji, and lone surrogates pass through the pass whole', () => {
  const text = 'caf\u00e9 \u{1F62B} \u6F22\u5B57 \ud800 end';
  assert.equal(run(text).text, text);
});

test('a very long text never makes the pass throw: every shape of hostile run, at 16 MiB, ends in a result in a time in proportion to its size', () => {
  const size = 16 * 1024 * 1024;
  const inputs: Record<string, string> = {
    mixed: 'aB1'.repeat(Math.floor(size / 3)), lower: 'g'.repeat(size), at: `${'g'.repeat(size)}@`, slash: `/Users/${'g'.repeat(size)}`, dash: '-'.repeat(size), windows: `C:\\Users\\${'g'.repeat(size)}`,
    dots: 'a.'.repeat(size / 2), spaced: '1 '.repeat(size / 2), key: `-----BEGIN PRIVATE KEY-----${'x'.repeat(size)}`, lines: 'word '.repeat(size / 5),
  };
  for (const [name, input] of Object.entries(inputs)) {
    const started = Date.now();
    const result = redact(input);
    assert.equal(typeof result.text, 'string', name);
    assert.ok(Date.now() - started < 20_000, `${name} took ${Date.now() - started} ms`);
  }
  assert.deepEqual(redact(inputs['mixed'] ?? ''), { text: '[redacted]', counts: { homePath: 0, email: 0, phone: 0, token: 1 }, total: 1 });
});

test('a text of 64 MiB, the cap of one field, goes through the pass whole, and a token in the middle of it is found', () => {
  const token = `sk${'-'}${'z'.repeat(24)}`;
  const text = `${'word '.repeat(6_000_000)}${token} ${'word '.repeat(6_000_000)}`;
  const result = redact(text);
  assert.equal(result.counts.token, 1);
  assert.equal(result.text.includes('zzzz'), false);
  const run = redact('aB1'.repeat(Math.floor((64 * 1024 * 1024) / 3)));
  assert.equal(run.text, '[redacted]');
  assert.equal(redact(`sk-${'g'.repeat(64 * 1024 * 1024)}`).counts.token >= 1, true, 'a token prefix in front of a run that fills the field');
});

test('a token that crosses the edge of a piece of the pass is still found whole', () => {
  const token = `sk${'-'}${'q'.repeat(24)}`;
  for (const offset of [0, 1, 7, 20]) {
    const text = `${'x'.repeat(1024 * 1024 - offset)} ${token} tail`;
    const spaced = `${'word '.repeat(209_714)}${' '.repeat(offset)}${token}`;
    assert.equal(redact(text).text.includes('qqqq'), false, `solid ${offset}`);
    assert.equal(redact(spaced).text.includes('qqqq'), false, `spaced ${offset}`);
  }
});

// ---- More shapes. Each shape has a test that it is replaced and a guard that an ordinary value like it is not. Values are fake, and the secret shapes are built at run time.

const hex = (length: number): string => 'a1b2c3d4e5f60718'.repeat(Math.ceil(length / 16)).slice(0, length);

test('a lower-case hex run of 32 or more characters is replaced, and a short sha, a 12-digit id, and a date are not', () => {
  assert.equal(run(`key ${hex(32)} end`).text, 'key [redacted] end');
  assert.equal(run(`key ${hex(64)} end`).counts.token, 1);
  for (const text of ['commit a1b2c3d fixed it', `sha ${hex(12)}`, 'order 123456789012 shipped', 'on 2026-11-29 at 12:00', `id ${hex(31)}`]) assert.equal(run(text).text, text, text);
});

test('a bearer token is replaced, and the word bearer alone is not', () => {
  assert.equal(run(`Authorization: Bearer ${'ab12'.repeat(6)}`).text, 'Authorization: [redacted]');
  assert.equal(run('bearer of bad news and the Bearer cap').text, 'bearer of bad news and the Bearer cap');
  assert.equal(run('Bearer short').text, 'Bearer short');
});

test('a credential in a URL is removed whole, the user name too, and the host needs no dot', () => {
  assert.equal(run('clone https://deploy-bot:hunter2pass@git.example.invalid/repo.git now').text, 'clone https://[redacted]@git.example.invalid/repo.git now');
  assert.equal(run('postgres://admin:pa55w0rd@localhost:5432/db').text, 'postgres://[redacted]@localhost:5432/db');
  assert.equal(run('db://user:secret@dbhost').counts.token, 1);
  for (const text of ['https://example.invalid/path?x=1', 'see http://localhost:8080/a/b', 'time 10:30:15 at host']) assert.equal(run(text).text, text, text);
});

test('the value of a key that names a secret is replaced and the key is kept', () => {
  const cases: [string, string][] = [
    ['password=hunter2', 'password=[redacted]'], ['PASSWD: abc123xyz', 'PASSWD: [redacted]'], ['DB_SECRET="s3cr3t value"', 'DB_SECRET="[redacted]"'], ['{"token": "abcdef123"}', '{"token": "[redacted]"}'],
    ['api_key=XYZ', 'api_key=[redacted]'], ['apikey: XYZ', 'apikey: [redacted]'], ['api-key = XYZ', 'api-key = [redacted]'], ['access_key=XYZ', 'access_key=[redacted]'], ['authorization: abc', 'authorization: [redacted]'],
  ];
  for (const [text, expected] of cases) assert.equal(run(text).text, expected, text);
  for (const text of ['tokens: 5', 'the token count was low', 'password rules are strict', 'secretary: Ann', 'passwords=none?']) assert.equal(run(text).text, text, text);
  assert.equal(run('password=[redacted]').total, 0);
});

test('a private key block of any kind is cut, a PGP block too', () => {
  for (const kind of ['EC PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'PGP PRIVATE KEY BLOCK']) {
    const block = `-----BEGIN ${kind}-----\nAAAA\nBBBB\n-----END ${kind}-----`;
    assert.equal(run(`a ${block} z`).text, 'a [redacted] z', kind);
  }
  const lone = `-----BEGIN ${'PGP PRIVATE KEY BLOCK'}-----\nAAAA`;
  assert.equal(run(lone).text, '[redacted]');
  assert.equal(run('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----').total, 0);
  assert.equal(run('-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----').total, 0);
});

test('more token shapes: npm in any case, Google, GitLab, a Slack hook, an SSN, and an AWS-style secret', () => {
  const samples: Record<string, string> = {
    npm: `npm${'_'}${'a1B2c3D4e5'.repeat(3)}`, npmUpper: `NPM${'_'}${'A1B2C3D4E5'.repeat(3)}`, google: `AI${'za'}${'Sy'}${'a1B2c3D4e5-_'.repeat(3)}`, gitlab: `glp${'at-'}${'a1B2c3D4e5'.repeat(2)}`,
    slack: `https://hooks.sl${'ack.com'}/services/T0000/B0000/${'x'.repeat(24)}`, ssn: '123-45-6789', aws: `${'wJalrXUtnFEMI/K7MDENG'}${'+bPxRfiCYEXAMPLEKEY'}`,
  };
  for (const [name, sample] of Object.entries(samples)) {
    const result = run(`before ${sample} after`);
    assert.equal(result.text, 'before [redacted] after', name);
    assert.equal(result.counts.token, 1, name);
  }
  for (const text of ['npm install left-pad', 'part 1234-56-7890', 'path /usr/lib/x+y/zzzzzzzz', '2026-11-29', 'the AIza prefix', 'a note of 12-34-5678']) assert.equal(run(text).text, text, text);
});

test('a long run is a token with any case once it is long enough, and a long line of dashes is not', () => {
  assert.equal(run(`x ${'g'.repeat(80)} y`).text, 'x [redacted] y');
  assert.equal(run(`x ${'G'.repeat(80)} y`).counts.token, 1);
  assert.equal(run(`x ${'g'.repeat(63)} y`).text, `x ${'g'.repeat(63)} y`);
  assert.equal(run(`${'-'.repeat(120)}`).text, '-'.repeat(120));
  assert.equal(run(`${'='.repeat(100)}`).total, 0);
});

test('more home folders: root, a Windows drive under WSL, an encoded path, a JSON-escaped path, and a name with a space', () => {
  assert.equal(run('open /root/work/a.ts').text, 'open ~/work/a.ts');
  assert.equal(run('open /mnt/c/Users/fixture-user/a.ts').text, 'open ~/a.ts');
  assert.equal(run('https://x.invalid/?p=%2FUsers%2Ffixture-user%2Fa.ts').text, 'https://x.invalid/?p=~%2Fa.ts');
  assert.equal(run('{"p":"\\/Users\\/fixture-user\\/a.ts"}').text, '{"p":"~\\/a.ts"}');
  assert.equal(run('open /Users/Jane Doe/Documents/a.ts').text, 'open ~/Documents/a.ts');
  assert.equal(run('open C:\\Users\\Jane Doe\\a.ts').text, 'open ~\\a.ts');
  assert.equal(run('see /Users/jane and then /x').text, 'see ~ and then /x');
  assert.equal(run('the /root cause and /rooted').text, 'the /root cause and /rooted');
  assert.equal(run('/Users/Shared/data and /usr/local').total, 0);
});

test('the limits stay as they are: names, bare ten-digit numbers, UUIDs, IP addresses, and split secrets are not replaced', () => {
  for (const text of ['call Jane Doe at 12 Main Street', '5550100199', '00000000-0000-4000-8000-0000000000a1', '192.168.100.200', `sk${'-'}ab cd`]) assert.equal(run(text).text, text, text);
});

test('the new shapes take time in proportion to the length of a hostile text', () => {
  const size = 4 * 1024 * 1024;
  const inputs = [
    'password='.repeat(size / 9), 'token: "'.repeat(size / 8), '://a:'.repeat(size / 5), 'Bearer '.repeat(size / 7), '/Users/a b c d '.repeat(size / 15), 'C:\\Users\\a b '.repeat(size / 14), `/Users/${'a '.repeat(size / 2)}`,
    '%2FUsers%2F'.repeat(size / 11), '\\/Users\\/'.repeat(size / 9), `${'a/'.repeat(size / 2)}+`, '1-'.repeat(size / 2), '-----BEGIN PGP PRIVATE KEY BLOCK-----\n'.repeat(size / 38), 'hooks.slack.com/services/'.repeat(size / 25),
  ];
  for (const input of inputs) {
    const started = Date.now();
    redact(input);
    assert.ok(Date.now() - started < 8000, `${input.slice(0, 14)} took ${Date.now() - started} ms`);
  }
});

test('Authorization takes the scheme word and the token, whatever the scheme, and a quoted value runs to its closing quote', () => {
  const cases: [string, string][] = [
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'Authorization: [redacted]'], ['authorization: Token abcdef123456', 'authorization: [redacted]'], ['authorization=Digest username8chars', 'authorization=[redacted]'],
    ['authorization: abc and more', 'authorization: [redacted] and more'], ['{"authorization": "Basic dXNlcjpwYXNzd29yZA=="}', '{"authorization": "[redacted]"}'],
    ['"password": "my long pass phrase"', '"password": "[redacted]"'], ["password = 'a b c d'", "password = '[redacted]'"], ['secret: "x"', 'secret: "[redacted]"'],
  ];
  for (const [text, expected] of cases) assert.equal(run(text).text, expected, text);
  for (const text of ['"passwordless": "x y"', 'the authorizations are: none', 'password rules: "keep it long"', '"token": ""']) assert.equal(run(text).text.includes('[redacted]'), false, text);
  assert.equal(run('"password": "[redacted]"').total, 0);
});

test('an AWS-style secret of 40 characters is found with a slash and no plus, and a plain path or a word is not', () => {
  assert.equal(run(`key ${'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'} end`).text, 'key [redacted] end');
  assert.equal(run(`key ${'wJalrXUtnFEMI+K7MDENGbPxRfiCYEXAMPLEKEY99'} end`).text, 'key [redacted] end');
  for (const text of ['open src/components/header/footer/aaaaaaaaaa', 'a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x', `${'Abc1'.repeat(10)}`, 'usr/local/lib/python3/site-packages/numpy']) assert.equal(run(text).text.includes('[redacted]') && !/^[A-Za-z0-9]{40}$/.test(text), false, text);
});

test('a credential in a URL is removed whole when the password holds an at sign or a slash', () => {
  for (const [text, expected] of [
    ['https://user:p@ss@host.example.invalid/x', 'https://[redacted]@host.example.invalid/x'], ['ftp://user:p/ss@host/dir', 'ftp://[redacted]@host/dir'], ['db://admin:a@b/c@dbhost:5432/x', 'db://[redacted]@dbhost:5432/x'],
  ] as const) assert.equal(run(text).text, expected, text);
  for (const text of ['http://example.invalid/a@b.invalid', 'http://localhost:8080/path', 'see https://example.invalid/x?y=1']) assert.equal(run(text).text.includes('[redacted]') && !text.includes('a@b.invalid'), false, text);
});

test('a home folder with a space at the end of a line or of the text is read to the end of its name', () => {
  assert.equal(run('cd /Users/Jane Doe').text, 'cd ~');
  assert.equal(run('cd /Users/Jane Doe\nls').text, 'cd ~\nls');
  assert.equal(run('cd /Users/Jane Doe\r\nls').text, 'cd ~\r\nls');
  assert.equal(run('cd C:\\Users\\Jane Doe').text, 'cd ~');
  assert.equal(run('see /Users/jane and then /x').text, 'see ~ and then /x');
  assert.equal(run('see /Users/jane and then more words here').text, 'see ~ and then more words here');
});

test('a home folder in a WSL share is replaced', () => {
  assert.equal(run('open \\\\wsl$\\Ubuntu\\home\\bob\\x.ts').text, 'open ~\\x.ts');
  assert.equal(run('open \\\\wsl.localhost\\Ubuntu\\home\\Jane Doe\\x.ts').text, 'open ~\\x.ts');
  assert.equal(run('open \\\\server\\share\\file.ts').text, 'open \\\\server\\share\\file.ts');
});

/** A secret that a piece edge can split, with the parts of it that must not be left in the text. */
const SECRETS: Record<string, { text: string; leftovers: string[] }> = {
  akia: { text: `AK${'IA'}ABCDEFGHIJKLMNOP`, leftovers: ['ABCDEFGH', 'IJKLMNOP'] },
  ssn: { text: '123-45-6789', leftovers: ['6789', '45-6'] },
  email: { text: 'fixture.person@example.invalid', leftovers: ['example.invalid', 'fixture.person@'] },
  phone: { text: '+1 (555) 010-0199', leftovers: ['010-0199', '(555)'] },
  url: { text: 'https://deploy-bot:hunter2pass@git.example.invalid/repo', leftovers: ['hunter2pass', 'deploy-bot'] },
  password: { text: 'password=hunter2value', leftovers: ['hunter2value'] },
  home: { text: '/Users/Jane Doe/work/a.ts', leftovers: ['Jane', 'Doe'] },
};

test('a secret that stands on the edge of a piece of the pass is found, at every place, when a space or a line is near the edge', () => {
  const edge = 1024 * 1024;
  for (const [name, { text, leftovers }] of Object.entries(SECRETS)) {
    for (let offset = 0; offset <= text.length; offset += 1) {
      const filler = 'word '.repeat(Math.ceil(edge / 5));
      const input = `${filler.slice(0, edge - offset - 1)} ${text} tail ${filler.slice(0, 200)}`;
      const out = redact(input).text;
      for (const left of leftovers) assert.equal(out.includes(left), false, `${name} at ${offset} leaves ${left}`);
    }
  }
});

test('a secret that stands on the edge of a piece of the pass is found, at every place, when the text has no break for a long way', () => {
  const edge = 1024 * 1024;
  for (const [name, { text, leftovers }] of Object.entries(SECRETS)) {
    for (let offset = 0; offset <= text.length; offset += 1) {
      const filler = '#!'.repeat(edge);
      const input = `${filler.slice(0, edge - offset)}${text}${filler.slice(0, 100)}`;
      const out = redact(input).text;
      for (const left of leftovers) assert.equal(out.includes(left), false, `${name} at ${offset} leaves ${left}`);
    }
  }
});

test('a text that is cut into pieces gives the same counts as the same secrets in a short text', () => {
  const edge = 1024 * 1024;
  const text = `${'word '.repeat(Math.ceil(edge / 5)).slice(0, edge - 6)} +1 (555) 010-0199 and ${'AKIA'}${'ABCDEFGHIJKLMNOP'} tail`;
  const result = redact(text);
  assert.deepEqual([result.counts.phone, result.counts.token], [1, 1]);
});

test('the length at which a run is a secret is exact: 31 and 32 characters of mixed case with a digit, 63 and 64 of letters, and half letters at 64', () => {
  const mixed = (length: number): string => 'aB3'.repeat(Math.ceil(length / 3)).slice(0, length);
  assert.equal(run(`key ${mixed(31)} end`).text, `key ${mixed(31)} end`);
  assert.equal(run(`key ${mixed(32)} end`).text, 'key [redacted] end');
  assert.equal(run(`key ${'g'.repeat(63)} end`).text, `key ${'g'.repeat(63)} end`);
  assert.equal(run(`key ${'g'.repeat(64)} end`).text, 'key [redacted] end');
  // 32 letters and 32 dashes is half letters, and one letter less is not.
  assert.equal(run(`key ${'g-'.repeat(32)} end`).text, 'key [redacted] end');
  assert.equal(run(`key ${'g-'.repeat(31)}-- end`).text, `key ${'g-'.repeat(31)}-- end`);
  assert.equal(run(`key ${'a'.repeat(31)} end`).text, `key ${'a'.repeat(31)} end`);
  assert.equal(run(`key ${'a'.repeat(32)} end`).text, 'key [redacted] end');
  assert.equal(run(`key ${'A1'.repeat(16)} end`).text, `key ${'A1'.repeat(16)} end`);
});

test('a value of 6,000 characters that stands before, on, or after the edge of a piece is replaced whole, because a piece cuts at a space and leaves a long match to the piece that holds it', () => {
  const edge = 1024 * 1024;
  const value = 'ab.'.repeat(2000);
  for (const place of [-100, -10, 0, 10, 100, 2000]) {
    const filler = 'word '.repeat(Math.ceil(edge / 5) + 2000);
    const head = filler.slice(0, edge + place - 1);
    const out = run(`${head} password=${value} tail`).text;
    assert.equal(out.includes('ab.ab.ab.'), false, `at ${place}`);
    assert.equal(out.includes('password=[redacted] tail'), true, `at ${place}`);
  }
});

test('an AWS-style secret needs a digit, so a path of mixed case with a slash and no digit stays', () => {
  const path = 'src/components/HeaderFooterNavigationBarTop'.slice(0, 40);
  assert.equal(path.length, 40);
  assert.equal(run(`open ${path} now`).text, `open ${path} now`);
  assert.equal(run(`open ${path.slice(0, 39)}7 now`).text, 'open [redacted] now');
});

test('a URL with a host and a port, then a path that holds an at sign, is not a credential: a package, an image, a scope, and a long path stay as they are', () => {
  for (const text of [
    'http://localhost:3000/api/users@2x.png', 'npm i http://registry:4873/pkg@1.2.3', 'http://localhost:5173/@vite/client', 'https://example.com:443/a/b/c@d/e',
    'http://localhost:8080/@scope/pkg', 'see http://host:9/p@q now', 'https://cdn.example.invalid:8443/img/a@2x.png?x=1',
  ]) assert.equal(run(text).text, text, text);
});

test('a credential in a URL is still removed when the password holds an at sign, a slash, a colon, or digits only, and a host follows the last at sign', () => {
  for (const [text, expected] of [
    ['https://u:p@w@host.example.invalid/x', 'https://[redacted]@host.example.invalid/x'], ['https://user:pa/ss@host/x', 'https://[redacted]@host/x'], ['ssh://git:pa:ss@github.invalid:22/x', 'ssh://[redacted]@github.invalid:22/x'],
    ['postgres://user:12345@db', 'postgres://[redacted]@db'], ['postgres://user:12345@db:5432/app', 'postgres://[redacted]@db:5432/app'], ['clone https://bot:tok/en@git.example.invalid.', 'clone https://[redacted]@git.example.invalid.'],
  ] as const) assert.equal(run(text).text, expected, text);
});

test('an address with a file name, a version, or a number for a domain is not an email: a retina image, a package version, and a scoped name stay', () => {
  for (const text of ['users@2x.png', 'pkg@1.2.3', 'icon@3x.webp and logo@2x.svg', 'lodash@4.17.21']) assert.equal(run(text).text, text, text);
  for (const text of ['write to bob@example.com now', 'bob.smith+tag@mail.example.co.uk', 'x@y.io']) assert.equal(run(text).counts.email, 1, text);
});

test('a text of more than one piece comes out exactly as the same text would if it were replaced part by part, when each replacement is shorter than the text it hides', () => {
  const key = `AKIA${'ABCDEFGHIJKLMNOP'}`;
  const unit = `${key} `;
  const edge = 1024 * 1024;
  const body = unit.repeat(Math.ceil(edge / unit.length) + 5);
  for (const tail of ['', 'password=' + 'ab.'.repeat(1500) + ' end', `${'x'.repeat(3)} ${key}`]) {
    const input = `${body}${tail}`;
    const expected = `${'[redacted] '.repeat(Math.ceil(edge / unit.length) + 5)}${tail.replace(key, '[redacted]').replace(/password=(?:ab\.)+/, 'password=[redacted]')}`;
    assert.equal(run(input).text, expected, tail.slice(0, 20));
  }
});

test('a piece is cut at a comma, a quote, a semicolon, a space, or a line, so that a long value after it is whole in the next piece', () => {
  const edge = 1024 * 1024;
  const value = 'ab.'.repeat(2000);
  for (const separator of [',', '"', "'", ';', ' ', '\n']) {
    const unit = `word${separator}`;
    const filler = unit.repeat(Math.ceil(edge / 5) + 2000);
    for (const place of [-100, 100]) {
      // The value starts right after a separator, so a cut at that separator is the only way that the value is whole.
      const cut = Math.floor((edge + place) / 5) * 5;
      const out = run(`${filler.slice(0, cut)}password=${value} tail`).text;
      assert.equal(out.includes('ab.ab.ab.'), false, `${JSON.stringify(separator)} at ${place}`);
      assert.equal(out.endsWith('password=[redacted] tail'), true, `${JSON.stringify(separator)} at ${place}`);
    }
  }
});

test('an AWS-style secret needs an upper-case letter and a lower-case letter, so a lower-case path with a digit and a slash stays', () => {
  const lower = 'abcdefghijklmnopqrstuvwxyz/0123456789ab';
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ/0123456789AB';
  for (const text of [`${lower}c`, `${upper}C`]) { assert.equal(text.length, 40); assert.equal(run(`open ${text} now`).text, `open ${text} now`, text); }
});

test('a URL credential needs a host after its at sign: an at sign that ends a text, or that a slash follows, is not one, and a bracketed address is a host', () => {
  for (const text of ['see https://user:pass@', 'https://user:pass@ and more', 'https://user:pass@/path', 'https://user:pass@"x"']) assert.equal(run(text).counts.token, 0, text);
  assert.equal(run('db://user:pass@[::1]:5432/app').text, 'db://[redacted]@[::1]:5432/app');
});

test('an address whose last label only starts like a file name is an email: a word boundary ends the name of a file', () => {
  for (const text of ['bob@host.maps', 'bob@corp.jsx2', 'bob@site.pngs', 'bob@x.mapping.org']) assert.equal(run(text).counts.email, 1, text);
});

test('the host rule of a URL credential: every shape, both ways, in one table', () => {
  const redacted: [string, string][] = [
    ['redis://:pw@host', 'redis://[redacted]@host'], ['mongodb://u:p@h1:27017,h2:27017/db', 'mongodb://[redacted]@h1:27017,h2:27017/db'], ['mongodb://u:p@h1,h2/db', 'mongodb://[redacted]@h1,h2/db'],
    ['postgresql://u:pw@h1,h2/db', 'postgresql://[redacted]@h1,h2/db'], ['amqp://u:p@host;vhost', 'amqp://[redacted]@host;vhost'], ['ftp://u:p@host\\path', 'ftp://[redacted]@host\\path'],
    ['https://u:p@host,next', 'https://[redacted]@host,next'], ['postgres://admin:s3cret@db_primary:5432/app', 'postgres://[redacted]@db_primary:5432/app'], ['redis://:pw@redis_cache:6379', 'redis://[redacted]@redis_cache:6379'],
    ['mongodb://u:p%40ss@mongo_1/db', 'mongodb://[redacted]@mongo_1/db'], ['https://u:p@HOST_NAME/x', 'https://[redacted]@HOST_NAME/x'], ['https://user:pass@münchen.de/x', 'https://[redacted]@münchen.de/x'],
    ['https://u:p@-bad/x', 'https://[redacted]@-bad/x'], ['db://u:p@host?ssl=1', 'db://[redacted]@host?ssl=1'], ['db://u:p@host#frag', 'db://[redacted]@host#frag'], ['(db://u:p@host)', '(db://[redacted]@host)'],
    ['"db://u:p@host"', '"db://[redacted]@host"'], ['<db://u:p@host>', '<db://[redacted]@host>'], ['db://u:p@host&x=1', 'db://[redacted]@host&x=1'], ['db://u:p@host', 'db://[redacted]@host'], ['db://u:p@host.', 'db://[redacted]@host.'],
    ['db://u:p@[::1]:5432/a', 'db://[redacted]@[::1]:5432/a'], ['https://u:p@w@host.example.invalid/x', 'https://[redacted]@host.example.invalid/x'], ['https://user:pa/ss@host/x', 'https://[redacted]@host/x'],
  ];
  const kept = [
    'http://localhost:3000/api/users@2x.png', 'http://localhost:5173/@vite/client', 'npm i http://registry:4873/pkg@1.2.3', 'http://host:80/path?next=https://other.com/a@b', 'https://example.com:443/a/b/c@d/e', 'import "@scope/pkg"',
    'https://user:pass@', 'https://user:pass@ and more', 'https://user:pass@/path', 'https://user:pass@"x"',
  ];
  for (const [text, expected] of redacted) assert.equal(run(text).text, expected, text);
  for (const text of kept) assert.equal(run(text).counts.token, 0, text);
});

test('a URL credential may have a user of 256 characters and a password of 1,024, and a longer one is not read as a credential', () => {
  const user = (size: number): string => 'u.'.repeat(size / 2);
  const password = (size: number): string => 'p/'.repeat(size / 2);
  for (const size of [128, 129, 255, 256]) assert.equal(run(`https://${user(size)}:pw@host.example.invalid/x`).text, 'https://[redacted]@host.example.invalid/x', `user ${size}`);
  assert.equal(run(`https://${user(258)}:pw@host.example.invalid/x`).text.includes('[redacted]@'), false);
  for (const size of [256, 257, 1000, 1024]) assert.equal(run(`https://user:${password(size)}@host.example.invalid/x`).text, 'https://[redacted]@host.example.invalid/x', `password ${size}`);
  assert.equal(run(`https://user:${password(1026)}@host.example.invalid/x`).text.includes('[redacted]@'), false);
});

test('the URL credential pass takes time in proportion to a 16 MiB hostile text', () => {
  const size = 16 * 1024 * 1024;
  for (const input of ['://a:'.repeat(size / 5), `${'://a:'.repeat(size / 5)}@`, '://a:@'.repeat(size / 6), `https://${'u'.repeat(200)}:`.repeat(size / 210)]) {
    const started = Date.now();
    redact(input);
    assert.ok(Date.now() - started < 30_000, `${input.slice(0, 12)} took ${Date.now() - started} ms`);
  }
});

/** The regular expression that read URL credentials before the scan took its place. It is kept here to prove that the scan gives the same text. */
const OLD_URL_CREDENTIAL = /(?<=:\/\/)[^\s/@:]{0,256}:(?!\d{1,5}\/)[^\s]{0,1024}@(?=\[|[\p{L}\p{N}._-]+(?::\d{1,5})?(?:[/?#\\;,&)\]"'<>\s]|$))/gu;

test('the scan of URL credentials gives the same text as the regular expression that it replaced, on 2,000 strings that look like URLs', () => {
  const pieces = ['http://', '://', 'https://', 'a', 'b', 'u', 'p', 'x1', '12', '12345/', '123456/', '1', ':', ':', '/', '/', '@', '@', '@', ' ', '\n', '.', '_', '-', 'host', 'h1,h2', ',', ';', '&', '?', '#', '\\', ')', ']', '[', '[::1]', '"', "'", '<', '>', '%40', 'ü', 'é', 'ñ', ':80', ':8080/', 'u:p@', 'user:pass@', ':pw@', '@host', '@@', '://:'];
  let seed = 20_261_129;
  const next = (): number => { seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0; return seed; };
  let changed = 0;
  for (let round = 0; round < 2_000; round += 1) {
    let text = '';
    for (let count = 2 + (next() % 24); count > 0; count -= 1) text += pieces[next() % pieces.length];
    const expected = text.replace(OLD_URL_CREDENTIAL, '[redacted]@');
    const got = cutUrlCredentials(text, { start: 0, limit: Number.POSITIVE_INFINITY });
    assert.equal(got.text, expected, JSON.stringify(text));
    assert.equal(got.count, expected === text ? 0 : [...text.matchAll(OLD_URL_CREDENTIAL)].length, JSON.stringify(text));
    if (expected !== text) changed += 1;
  }
  assert.ok(changed > 100, `${changed} of the strings held a credential`);
});

test('the scan gives the same text on long users and passwords, at the edges of their sizes', () => {
  for (const [user, password] of [[255, 1023], [256, 1024], [257, 1024], [256, 1025], [0, 1024], [0, 1025], [1, 0]] as const) {
    for (const host of ['@host/x', '@host', '@', '@/x', '@h@h2 x']) {
      const text = `see https://${'u'.repeat(user)}:${'p.'.repeat(Math.ceil(password / 2)).slice(0, password)}${host} end`;
      assert.equal(cutUrlCredentials(text, { start: 0, limit: Number.POSITIVE_INFINITY }).text, text.replace(OLD_URL_CREDENTIAL, '[redacted]@'), `${user} ${password} ${host}`);
    }
  }
});

test('a text of 16 MiB that is made of the shapes of a URL credential is read in a few seconds, whatever the shape', () => {
  const size = 16 * 1024 * 1024;
  for (const shape of ['://:a@', 'http://a:b@', 'http://u:p@h:1', '://:', '://a:', '://a:b', '://:@', '://a:@@@@']) {
    const input = shape.repeat(Math.floor(size / shape.length));
    const started = Date.now();
    redact(input);
    assert.ok(Date.now() - started < 5_000, `${shape} took ${Date.now() - started} ms`);
  }
});

test('a credential that ends just past the edge of a piece is replaced once, in a text of three pieces, and the replacements before it do not move the edges', () => {
  const edge = 1024 * 1024;
  const url = 'https://deploy-bot:hunter2pass@git.example.invalid/repo';
  const filler = '#!'.repeat(edge);
  for (const before of [60, 30, 10, 1]) {
    const text = `${filler.slice(0, edge - before)}${url}${filler.slice(0, 2 * edge + 200)}`;
    const expected = `${filler.slice(0, edge - before)}https://[redacted]@git.example.invalid/repo${filler.slice(0, 2 * edge + 200)}`;
    assert.equal(run(text).text, expected, `at ${before}`);
  }
  const unit = 'http://user:longpassword12345@h.example.invalid/x ';
  const body = unit.repeat(Math.ceil((2 * edge) / unit.length));
  assert.equal(run(body).text, 'http://[redacted]@h.example.invalid/x '.repeat(Math.ceil((2 * edge) / unit.length)).replace(/ $/, ' '));
});
