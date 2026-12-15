import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseEnv } from 'node:util';
import { loadConfig } from './index.mjs';
import { setup } from './setup.mjs';

function instance(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-local-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('local setup creates a loopback instance and preserves both keys on subsequent starts', t => {
  const dir = instance(t);
  const read = () => parseEnv(readFileSync(join(dir, '.env'), 'utf8'));
  assert.equal(setup(dir), true);
  const original = read();
  const config = loadConfig(original);
  assert.equal(config.publicBind, '127.0.0.1');
  assert.equal(config.origin, 'http://127.0.0.1:3210');
  assert.notEqual(original.WHALE_LOGIN_TOKEN, original.WHALE_MODEL_KEY);
  assert.equal(setup(dir), false);
  assert.deepEqual(read(), original);
  const remote = loadConfig({ ...original, WHALE_PUBLIC_ORIGIN: 'https://desktop.example.ts.net', WHALE_BEHIND_TLS_PROXY: 'true' });
  assert.equal(remote.publicBind, config.publicBind);
  assert.equal(remote.origin, 'https://desktop.example.ts.net');
  assert.deepEqual(remote.modelKey, config.modelKey);
});

test('local setup refuses to regenerate keys for an existing database', t => {
  const dir = instance(t);
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'data', 'whale-chat.sqlite'), '');
  assert.throws(() => setup(dir), /旧数据库/);
});
