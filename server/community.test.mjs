import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { createChatServer, loadConfig } from './index.mjs';

test('two keepers share a group, model identities stay isolated and nests are portable', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'whale-community-'));
  const endpoint = 'https://provider.example/v1/chat/completions';
  const bootstrap = randomBytes(32).toString('hex');
  const base = loadConfig({
    WHALE_LOGIN_TOKEN: bootstrap, WHALE_MODEL_KEY: randomBytes(32).toString('hex'),
    WHALE_DATA_DIR: directory, WHALE_MODEL_ENDPOINTS: endpoint,
  });
  const calls = [];
  let releaseReply = null;
  const config = { ...base, publicPort: 0 };
  const server = createChatServer(config, {
    completeModel: async (connection, messages) => {
      calls.push({ connection, messages });
      if (messages.some(message => message.content.includes('暂停这一轮'))) await new Promise(resolve => {
        releaseReply = resolve;
      });
      return `来自 ${connection.model}`;
    },
  });
  t.after(async () => {
    releaseReply?.();
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { publicAddress } = await server.start();
  const origin = `http://127.0.0.1:${publicAddress.port}`;
  config.origin = origin;

  function requester() {
    let cookie;
    return async function call(method, route, body, status = 200) {
      const response = await fetch(origin + route, {
        method,
        headers: {
          Origin: origin, ...(cookie ? { Cookie: cookie } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body && JSON.stringify(body),
      });
      const value = await response.json();
      assert.equal(response.status, status, `${method} ${route} ${JSON.stringify(value)}`);
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return value;
    };
  }
  async function eventually(predicate) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const result = await predicate();
      if (result) return result;
      await delay(80);
    }
    assert.fail('Timed out waiting for model job');
  }
  const anna = requester();
  const ben = requester();
  const outsider = requester();
  for (const [call, name] of [[anna, 'Anna'], [ben, 'Ben'], [outsider, 'Outsider']])
    await call('POST', '/api/auth/register', {
      email: `${name}@example.test`, password: 'sample password 123', displayName: name,
      ...(name === 'Anna' ? { bootstrapToken: bootstrap } : {}),
    });
  const first = (await anna('PUT', '/api/whales/me', { name: '同名鲸', persona: 'A 私有角色' })).whale;
  const second = (await ben('PUT', '/api/whales/me', { name: '同名鲸', persona: 'B 私有角色' })).whale;
  const annaModel = { endpoint, model: 'model-a', apiKey: 'fixture-key-for-anna' };
  const benModel = { endpoint, model: 'model-b', apiKey: 'fixture-key-for-ben' };
  await anna('PUT', '/api/whales/model', { ...annaModel, endpoint: 'https://wrong.example/chat/completions' }, 403);
  await anna('PUT', '/api/whales/model', annaModel);
  await ben('POST', '/api/whales/model/test', benModel);
  await ben('PUT', '/api/whales/model', benModel);
  const settings = await ben('GET', '/api/whales/me');
  assert.deepEqual(settings.connection, { endpoint, model: 'model-b' });
  const db = new DatabaseSync(base.database, { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) AS count FROM model_connections WHERE secret LIKE ?')
    .get('%fixture-key%').count, 0);
  db.close();

  const group = (await anna('POST', '/api/groups', { name: '两只鲸鱼' })).group.id;
  assert.ok((await ben('POST', '/api/groups', { name: '本群之外' })).group.id);
  const members = `/api/groups/${group}`;
  const timeline = `${members}/messages`;
  await anna('POST', `${members}/invitations`, { email: 'ben@example.test' });
  const invite = (await ben('GET', '/api/invitations')).invitations[0];
  await ben('POST', `/api/invitations/${invite.id}/accept`, {});
  assert.equal((await anna('POST', `${members}/whales/${first.id}`, {})).joined, true);
  await outsider('GET', `${members}/whales`, undefined, 404);
  await ben('POST', `${members}/whales/${second.id}`, {});
  const whaleInvite = (await anna('GET', '/api/whales/invitations')).invitations[0].id;
  await ben('POST', `/api/whales/invitations/${whaleInvite}/accept`, {}, 404);
  await anna('POST', timeline, { clientId: 'before-join', text: '入群前旧话题' });
  await anna('POST', `/api/whales/invitations/${whaleInvite}/accept`, {});
  assert.equal((await ben('GET', `${members}/whales`)).whales.length, 2);
  await anna('PUT', `${members}/whales/${second.id}/wake`, { active: false }, 404);
  await ben('PUT', `${members}/whales/${second.id}/wake`, {
    active: false, name: false, sample: 100, keywords: ['开饭'],
  });
  await ben('POST', '/api/messages', { clientId: 'private', text: 'B 的私聊秘密' });
  await eventually(() => calls.find(call => call.messages.some(message => message.content.includes('私聊秘密'))));
  assert.ok(!(await anna('GET', '/api/messages')).messages.some(message => message.text.includes('私聊秘密')));

  const quiet = calls.length;
  await anna('POST', timeline, { clientId: 'quiet', text: '普通聊天' });
  await delay(500);
  assert.equal(calls.length, quiet);
  const mention = { clientId: 'specific', text: `@${second.id} 同名鲸 你好` };
  await anna('POST', timeline, mention);
  await anna('POST', timeline, mention);
  const reply = await eventually(async () => (await anna('GET', timeline)).messages.find(message => message.whaleId === second.id));
  assert.equal(reply.speakerName, '同名鲸');
  const invocation = calls.find(call => call.messages.some(message => message.content.includes('同名鲸 你好')));
  assert.equal(invocation.connection.apiKey, benModel.apiKey);
  assert.ok(!invocation.messages.some(message => /入群前旧话题|私聊秘密/u.test(message.content)));
  assert.equal(calls.filter(call => call.messages.some(message => message.content.includes('同名鲸 你好'))).length, 1);
  await anna('POST', timeline, { clientId: 'quoted', text: `>>${reply.id} 引用回复` });
  assert.equal((await eventually(() => calls.find(call => call.messages.some(message =>
    message.content.includes('引用回复'))))).connection.model, 'model-b');
  await anna('POST', timeline, { clientId: 'keyword', text: '小鱼 开饭' });
  await eventually(() => calls.find(call => call.messages.some(message => message.content.includes('小鱼 开饭'))));

  const nest = `/api/whales/${second.id}/nest?group=${group}`;
  const pack = JSON.parse(await readFile(new URL('../examples/moonlit-nest.json', import.meta.url), 'utf8'));
  assert.deepEqual((await ben('POST', '/api/whales/me/nest/preview', pack)).pack, pack);
  assert.equal((await ben('GET', nest)).pack, null);
  await ben('PUT', '/api/whales/me/nest', pack);
  await ben('PUT', '/api/whales/me/nest', { ...pack, background: 'https://elsewhere.invalid/file.png' }, 400);
  const seen = await anna('GET', nest);
  assert.deepEqual(seen.pack, pack);
  await outsider('GET', nest, undefined, 404);
  await anna('POST', `/api/whales/${second.id}/nest/visit?group=${group}`, {
    id: randomBytes(16).toString('hex'), action: 'poke',
  });

  await anna('POST', timeline, { clientId: 'revoked', text: `@${second.id} 暂停这一轮` });
  await eventually(() => releaseReply);
  await ben('DELETE', `${members}/whales/${second.id}`);
  await anna('GET', nest, undefined, 404);
  releaseReply();
  releaseReply = null;
  await delay(500);
  const remaining = (await anna('GET', timeline)).messages.filter(message => message.whaleId === second.id);
  assert.equal(remaining.length, 3);
  await anna('GET', '/internal/inbox', undefined, 404);
  await server.close();
});
