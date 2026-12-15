import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { createChatServer, loadConfig } from './index.mjs';
import { createStore } from './storage.mjs';
import { createWhaleBehavior, validateBehavior } from './community-behavior.mjs';
import { plainWhaleReply, stickerIntent, stickerPlan, truthfulStickerReply } from './community-replies.mjs';
import { completeModel, listProviderModels, ModelProviderError } from './community-model.mjs';

test('provider model listing uses the same API prefix and returns unique model options', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://provider.example/openai/v1/models');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-key');
    return Response.json({ data: [{ id: 'model-a', name: 'Model A' }, { id: 'model-a' }, { id: 'model-b' }, { id: null }] });
  });
  const result = await listProviderModels({ endpoint: 'https://provider.example/openai/v1/chat/completions', apiKey: 'synthetic-key' },
    new AbortController().signal);
  assert.deepEqual(result, [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: '' }]);
});

test('chat text excludes assistant envelopes, directions, and unexecuted sticker claims', () => {
  const raw = '```json\n' + JSON.stringify({ 发言者: '汐灯', 身份: '其他发言者', 正文: '汐灯： （凑近看附件）我已经收藏了！这张好可爱。' }) + '\n```';
  const plan = stickerPlan({ text: raw }, '汐灯');
  assert.equal(plan.text, '我已经收藏了！这张好可爱。');
  assert.equal(truthfulStickerReply(plan.text, false, false), '这张好可爱。');
  assert.equal(plainWhaleReply('（小小声）汐灯：你好呀。\n[STICKER_ACTIONS] {"saveId":20}', '汐灯'), '你好呀。');
  assert.equal(stickerIntent('你收藏这个当表情包'), 'save');
  assert.equal(stickerIntent('你收藏呀'), 'save');
  assert.equal(stickerIntent('把你收藏的表情包发出来'), 'send');
  assert.equal(stickerIntent('你收藏了吗'), null);
  assert.equal(stickerIntent('你别收藏这张'), null);
});

test('model requests send the selected reasoning effort with the provider token limit', async t => {
  const openAi = 'https://api.openai.com/v1/chat/completions';
  const deepSeek = 'https://api.deepseek.com/chat/completions';
  const compatible = 'https://provider.example/v1/chat/completions';
  const messages = [{ role: 'user', content: 'hello' }];
  let request;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    request = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: 'hello' } }] });
  });
  for (const [endpoint, model, reasoningEffort, expected] of [
    [openAi, 'gpt-5', 'default', { max_tokens: 384 }],
    [openAi, 'gpt-5', 'high', { reasoning_effort: 'high', max_completion_tokens: 8192 }],
    [deepSeek, 'deepseek-flash', 'default', { thinking: { type: 'disabled' }, max_tokens: 384 }],
    [deepSeek, 'deepseek-flash', 'none', { thinking: { type: 'disabled' }, reasoning_effort: 'none', max_tokens: 384 }],
    [deepSeek, 'deepseek-v4-pro', 'max', { thinking: { type: 'enabled' }, reasoning_effort: 'max', max_tokens: 8192 }],
    [compatible, 'fixture', 'medium', { reasoning_effort: 'medium', max_tokens: 8192 }],
  ]) {
    await completeModel({ endpoint, model, reasoningEffort, apiKey: 'fixture' }, messages, new AbortController().signal);
    assert.deepEqual(request, { model, messages, ...expected });
  }
});

test('existing model settings migrate without losing the encrypted API key', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'whale-model-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'chat.sqlite');
  const key = randomBytes(32);
  const connection = { endpoint: 'https://provider.example/v1/chat/completions', model: 'fixture', apiKey: 'fixture-encrypted-key' };
  const original = createStore(filename, key);
  const { id } = original.createAccount({ email: 'owner@example.test', displayName: 'Owner', passwordHash: 'fixture', role: 'owner' });
  original.community.saveModel(id, connection);
  original.close();
  const legacy = new DatabaseSync(filename);
  legacy.exec('ALTER TABLE model_connections DROP COLUMN reasoningEffort');
  legacy.close();

  const migrated = createStore(filename, key);
  try {
    assert.deepEqual(migrated.community.model(id, true), { ...connection, reasoningEffort: 'default' });
  } finally {
    migrated.close();
  }
});

test('DeepSeek native sticker calls keep the action separate from reply text', async t => {
  const tools = [{ type: 'function', function: { name: 'send_sticker' } }];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const submitted = JSON.parse(options.body);
    assert.deepEqual(submitted.tools, tools);
    assert.equal(submitted.tool_choice, 'auto');
    assert.equal(submitted.thinking.type, 'disabled');
    return Response.json({ choices: [{ message: { content: null, tool_calls: [
      { type: 'function', function: { name: 'send_sticker', arguments: '{"stickerId":21}' } },
    ] } }], usage: { prompt_tokens: 16, completion_tokens: 4 } });
  });
  const received = await completeModel({ endpoint: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', apiKey: 'fixture' },
    [{ role: 'user', content: '小鲸鱼，好耶' }], new AbortController().signal, { tools });
  assert.equal(received.text, '');
  assert.equal(stickerPlan(received, '鲸鲸').sendId, 21);
  assert.equal(received.usage.completion_tokens, 4);
});

test('custom model requests require a public address from the configured resolver', async t => {
  const domains = [];
  t.mock.method(globalThis, 'fetch', async url => {
    domains.push(url.searchParams.get('name'));
    return Response.json({ Answer: [{ type: 1, data: '127.0.0.1' }, { type: 28, data: '::1' }] });
  });
  await assert.rejects(completeModel({ endpoint: 'https://model.example/v1/chat/completions', model: 'fixture', apiKey: 'fixture' },
    [], new AbortController().signal, { customEndpoint: true, resolver: new URL('https://resolver.example/dns-query') }),
  /provider_address_not_public/u);
  assert.deepEqual(domains, ['model.example', 'model.example']);
});

test('private turns merge despite legacy dives, group wake limits and dives stay independent', t => {
  const store = createStore(':memory:', randomBytes(32));
  t.after(() => store.close());
  const owner = store.createAccount({ email: 'keeper@example.test', displayName: 'Keeper', passwordHash: 'fixture', role: 'owner' });
  const behavior = store.community.behavior;
  const whale = store.community.saveWhale(owner.id, { name: '测试鲸', persona: '' });
  store.community.saveModel(owner.id, { endpoint: 'https://provider.example/v1/chat/completions', model: 'fixture', apiKey: 'fixture' });
  const now = Date.now();
  behavior.saveOptions(owner.id, validateBehavior({ diveMinSeconds: 30, diveMaxSeconds: 30, maxWakesPerMinute: 2,
    wakeKeywords: ['看看这个'], proactive: true, quietSeconds: 5, proactiveProbability: 100 }, true), true);
  const group = store.createGroup('测试唤醒', owner.id);
  assert.equal(store.community.invite(group.id, whale.id, owner.id).joined, true);
  behavior.saveOptions(owner.id, validateBehavior({ diveMinSeconds: 30, diveMaxSeconds: 30, minWakesPerMinute: 1, maxWakesPerMinute: 1, replyProbability: 0 }));
  function send(text, offset) {
    return store.addMessage({ conversationType: 'private', conversationId: `account:${owner.id}`, role: 'user',
      text, clientId: `test-${offset}`, senderAccountId: owner.id }, message => store.community.onMessage(message, owner.id, null, [], null, now + offset));
  }
  const ordinary = send('普通消息', 0);
  send('潜水期间的普通消息', 1000);
  send('来看看这个呀', 2000);
  const last = send('再看看这个', 3000);
  assert.equal(store.community.takeJob(now+3500), undefined);
  let job = store.community.takeJob(now+6100);
  assert.equal(job.messageId, last.id);
  assert.equal(job.firstMessage, ordinary.id);
  assert.equal(job.priority, 1);
  assert.equal(behavior.diving(whale.id,now+6500,true),false);
  store.community.finish(job.id, 'done');
  assert.equal(store.community.takeJob(now+6700), undefined);
  const groupMessage = store.addMessage({ conversationType: 'group', conversationId: String(group.id), role: 'user',
    text: '这里有一个普通话题', clientId: 'group-minimum', senderAccountId: owner.id },
  message => store.community.onMessage(message, owner.id, group.id, [], null, now + 7000));
  job = store.community.takeJob(now+7200);
  assert.equal(behavior.diving(whale.id,now+7400),true);
  assert.equal(job.messageId, groupMessage.id);
  store.community.finish(job.id, 'done');
  store.community.queueWarmup(now + 70_000);
  job = store.community.takeJob(now+70_100);
  assert.equal(job.messageId, null);
  assert.equal(job.groupId, null);
  store.community.finish(job.id, 'done');

  behavior.saveOptions(owner.id, validateBehavior({ minWakesPerMinute: 1, maxWakesPerMinute: 2, replyProbability: 0 }, true), true);
  const privateMinimum = send('最低次数接话', 135_000);
  job = store.community.takeJob(now+139_000);
  assert.equal(job.messageId, privateMinimum.id);
  store.community.finish(job.id, 'done');
  send('最低次数已满足', 141_000);
  assert.equal(store.community.takeJob(now+146_000), undefined);
});

test('existing behavior becomes a private snapshot on upgrade', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT);
    CREATE TABLE whales (id INTEGER PRIMARY KEY, ownerId INTEGER);
    CREATE TABLE whale_behavior (accountId INTEGER PRIMARY KEY REFERENCES accounts(id), settings TEXT NOT NULL);
    INSERT INTO accounts VALUES (1, 'keeper@example.test');
    INSERT INTO whale_behavior VALUES (1, '{"ownerTitle":"船长","autoSendStickers":true,"replyProbability":5,"minWakesPerMinute":2}');`);
  const transaction = callback => {
    db.exec('BEGIN IMMEDIATE');
    const result = callback();
    db.exec('COMMIT');
    return result;
  };
  const behavior = createWhaleBehavior(db, transaction);
  assert.equal(behavior.options(1, true).ownerTitle, '船长');
  assert.equal(behavior.options(1, true).autoSendStickers, true);
  assert.equal(behavior.options(1, true).replyProbability, 100);
  assert.equal(behavior.options(1, true).minWakesPerMinute, 0);
  assert.equal(behavior.options(1).replyProbability, 5);
  behavior.saveOptions(1, validateBehavior({ ownerTitle: '群友' }));
  assert.equal(createWhaleBehavior(db, transaction).options(1, true).ownerTitle, '船长');
});

test('spending combines existing dollar estimates with native RMB estimates', t => {
  const store = createStore(':memory:', randomBytes(32));
  t.after(() => store.close());
  const { id } = store.createAccount({ email: 'keeper@example.test', displayName: 'Keeper', passwordHash: 'fixture', role: 'owner' });
  const behavior = store.community.behavior;
  const official = { endpoint: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash' };
  const usd = { endpoint: 'https://provider.example/v1/chat/completions', model: 'fixture' };
  const now = Date.UTC(2026, 11, 8, 4);
  behavior.saveRates(id, usd, { currency: 'USD', input: 1, cached: 0, output: 0 });
  const usage = { prompt_tokens: 1_000_000, completion_tokens: 0 };
  behavior.recordUsage(id, usd, usage, 'reply', null, now - 86_400_000);
  behavior.recordUsage(id, official, usage, 'reply', null, now);
  const report = behavior.spending(id, official, { usdToCny: 6.75, now });
  assert.equal(report.usdToCny, 6.75);
  assert.deepEqual(report.rates, { currency: 'CNY', source: 'standard', input: 2, cached: 0.04, output: 8 });
  assert.deepEqual(report.today.costs, [{ currency: 'CNY', amount: 2 }]);
  assert.deepEqual(report.week.costs, [{ currency: 'CNY', amount: 8.75 }]);
  assert.deepEqual(report.total.costs, report.week.costs);
  assert.deepEqual(behavior.spending(id, null, { usdToCny: 7, now }).total.costs, [{ currency: 'CNY', amount: 9 }]);
});

test('two keepers share a group, model identities stay isolated and nests are portable', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'whale-community-'));
  const endpoint = 'https://provider.example/v1/chat/completions';
  const customBase = 'https://custom.provider.example/openai/v1/';
  const customEndpoint = 'https://custom.provider.example/openai/v1/chat/completions';
  const bootstrap = randomBytes(32).toString('hex');
  const base = loadConfig({
    WHALE_LOGIN_TOKEN: bootstrap, WHALE_MODEL_KEY: randomBytes(32).toString('hex'),
    WHALE_DATA_DIR: directory, WHALE_MODEL_ENDPOINTS: endpoint, WHALE_ALLOW_CUSTOM_MODEL_ENDPOINTS: 'true',
    WHALE_USD_TO_CNY: '6.75',
  });
  const calls = [];
  const listCalls = [];
  let releaseReply = null;
  const config = { ...base, publicPort: 0 };
  const server = createChatServer(config, {
    completeModel: async (connection, messages, _signal, { customEndpoint }) => {
      calls.push({ connection, messages, custom: customEndpoint });
      if (connection.reasoningEffort === 'xhigh') throw new ModelProviderError(400);
      if (messages[0].content.includes('闲时主动接话机会')) {
        assert.match(messages[0].content, /这是私聊.*\n[\s\S]*「领航员」/u);
        return '刚才那张图还挺可爱的。';
      }
      const last = messages.at(-1).content;
      if (last.includes('测试收藏表情')) {
        assert.match(messages[0].content, /船长/u);
        assert.equal(last, '测试收藏表情');
        const id = Number(/本条可收藏图片编号：(\d+)/u.exec(messages[0].content)[1]);
        return { text: '已接到。\n[STICKER_ACTIONS] ' + JSON.stringify({ saveId: id, label: '练习挥手' }),
          usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, completion_tokens: 25 } };
      }
      if (last.includes('测试发回表情')) {
        const id = Number(/本会话收藏：#(\d+)/u.exec(messages[0].content)[1]);
        return { text: '\n[STICKER_ACTIONS] ' + JSON.stringify({ sendId: id }),
          usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 20, completion_tokens: 25 } };
      }
      if (messages.some(message => message.content.includes('暂停这一轮'))) await new Promise(resolve => {
        releaseReply = resolve;
      });
      return `来自 ${connection.model}`;
    },
    listModels: async (connection, _signal, { customEndpoint }) => {
      listCalls.push({ ...connection, customEndpoint });
      if (connection.apiKey === 'rejected-synthetic-key') throw new ModelProviderError(401);
      return [{ id: 'model-b', name: 'Model B' }];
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
      const value = response.headers.get('content-type')?.startsWith('image/') ? Buffer.from(await response.arrayBuffer()) : await response.json();
      assert.equal(response.status, status, `${method} ${route} ${JSON.stringify(value)}`);
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return value;
    };
  }
  async function eventually(predicate, attempts = 100) {
    for (let attempt = 0; attempt < attempts; attempt++) {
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
  for (const invalid of ['http://provider.example/v1', 'https://127.0.0.1/v1', 'https://[::ffff:127.0.0.1]/v1'])
    await anna('PUT', '/api/whales/model', { ...annaModel, endpoint: invalid }, 400);
  await anna('PUT', '/api/whales/model', annaModel);
  await ben('POST', '/api/whales/model/test', { ...benModel, endpoint: customBase, reasoningEffort: 'low' });
  assert.equal(calls.at(-1).connection.reasoningEffort, 'low');
  assert.equal(calls.at(-1).connection.endpoint, customEndpoint);
  assert.equal(calls.at(-1).custom, true);
  const selectedModel = { ...benModel, endpoint: customEndpoint, reasoningEffort: 'high' };
  await ben('PUT', '/api/whales/model', selectedModel);
  const invalidEffort = await ben('PUT', '/api/whales/model', { ...selectedModel, reasoningEffort: 'unsupported' }, 400);
  assert.match(invalidEffort.error, /思考强度/u);
  const rejectedEffort = await ben('POST', '/api/whales/model/test', { ...selectedModel, reasoningEffort: 'xhigh' }, 502);
  assert.match(rejectedEffort.error, /思考强度/u);
  assert.deepEqual(await ben('POST', '/api/whales/models', { endpoint: customBase }), {
    models: [{ id: 'model-b', name: 'Model B' }],
  });
  assert.deepEqual(listCalls.at(-1), { endpoint: customEndpoint, apiKey: benModel.apiKey, customEndpoint: true });
  await ben('POST', '/api/whales/models', { endpoint }, 400);
  await outsider('POST', '/api/whales/models', { endpoint: customEndpoint }, 400);
  assert.equal(listCalls.length, 1);
  const rejected = await ben('POST', '/api/whales/models', { endpoint: customBase, apiKey: 'rejected-synthetic-key' }, 502);
  assert.match(rejected.error, /密钥/u);
  await ben('PUT', '/api/whales/model', { endpoint: customBase, model: 'model-b' });
  const settings = await ben('GET', '/api/whales/me');
  assert.deepEqual(settings.endpoints, [endpoint]);
  assert.equal(settings.allowCustomEndpoints, true);
  assert.equal(settings.supportsReasoningEffort, true);
  assert.deepEqual(settings.connection, { endpoint: customEndpoint, model: 'model-b', reasoningEffort: 'high' });
  const changed = await ben('PUT', '/api/whales/model', { endpoint: customBase, model: 'model-other' });
  assert.equal(changed.connection.reasoningEffort, 'default');
  await ben('PUT', '/api/whales/model', selectedModel);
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
  const studio = '/api/whales/' + second.id + '/nest/studio?group=' + group;
  const visit = { session: randomBytes(16).toString('hex'), id: randomBytes(16).toString('hex'), op: 'act', action: 'feed' };
  const beforeVisit = calls.length;
  await outsider('POST', studio, visit, 404);
  await anna('POST', studio, { ...visit, op:'begin' }, 404);
  const snack = await anna('POST', studio, visit);
  assert.equal(snack.life.food, 3);
  assert.equal(snack.life.hunger, 0);
  await delay(450);
  assert.equal(calls.length, beforeVisit);
  await ben('POST', '/api/messages', { clientId: 'private', text: 'B 的私聊秘密' });
  const privateCall = await eventually(() => calls.find(call => call.messages.some(message => message.content.includes('私聊秘密'))));
  assert.match(privateCall.messages[0].content, /近六小时做过吃饭/u);
  assert.equal(privateCall.connection.reasoningEffort, 'high');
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
  assert.match(invocation.messages[0].content, /近六小时做过吃饭/u);
  assert.doesNotMatch(invocation.messages[0].content, /Anna|example\.test|visitorId|feed/u);
  assert.equal(invocation.connection.apiKey, benModel.apiKey);
  assert.equal(invocation.connection.endpoint, customEndpoint);
  assert.equal(invocation.connection.reasoningEffort, 'high');
  assert.equal(invocation.custom, true);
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
  const motif = {version:2,name:'另一间小窝',skins:{chair:{image:pack.table,anchorY:12}}};
  const preview = (await ben('POST','/api/whales/me/nest/preview',motif)).pack;
  assert.equal(preview.skins.chair.anchorY,12);
  assert.equal(preview.actions,undefined);
  assert.deepEqual((await anna('GET',nest)).pack,pack);
  const suit = {name:'新衣', target:'紫鲸', actions:{stand:pack.actions.stand}};
  const theme = {...motif, role:'紫鲸', actions:{...pack.actions,water:pack.actions.sit}, outfits:[suit]};
  await ben('PUT','/api/whales/me/nest',theme);
  await ben('PUT','/api/whales/me/nest',{...theme,role:'不匹配'},400);
  await ben('PUT','/api/whales/me/nest',{...theme,skins:{bed:{image:'https://example.test/bed.png'}}},400);
  await ben('PUT','/api/whales/me/nest',{...theme,actions:{walk:pack.actions.walk}},400);
  assert.equal((await anna('GET',nest)).pack.role,'紫鲸');
  await ben('PUT','/api/whales/me/nest',{reset:true});
  assert.equal((await anna('GET',nest)).pack,null);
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

  await ben('PUT', '/api/whales/behavior', { diveMinSeconds: 10, diveMaxSeconds: 5 }, 400);
  await ben('PUT', '/api/whales/behavior', { ownerTitle: '群友', replyProbability: 12 });
  await ben('PUT', '/api/whales/behavior/private', { ownerEmail: 'ben@example.test', ownerTitle: '船长',
    autoSaveStickers: true, autoSendStickers: true });
  assert.equal((await ben('GET', '/api/whales/behavior')).options.ownerTitle, '群友');
  assert.equal((await ben('GET', '/api/whales/behavior')).options.replyProbability, 12);
  assert.equal((await ben('GET', '/api/whales/behavior/private')).options.ownerTitle, '船长');
  assert.equal((await outsider('GET', '/api/whales/behavior/private')).options.ownerTitle, '主人');
  const privateBehavior = '/api/whales/behavior/private';
  const original = (await ben('GET', privateBehavior)).options;
  await ben('PUT', privateBehavior, { ...original, replyStyle: 'persona', minBubbles: 5, maxBubbles: 3 }, 400);
  await ben('PUT', privateBehavior, { ...original, replyStyle: 'persona', talkLevel: 2, typingSpeed: 12 });
  // A settings form from before the upgrade does not know the new keys.
  await ben('PUT', privateBehavior, { ownerEmail: original.ownerEmail, ownerTitle: '船长', diveMinSeconds: 62,
    diveMaxSeconds: 62, autoSaveStickers: true, autoSendStickers: true });
  const updated = (await ben('GET', privateBehavior)).options;
  assert.deepEqual([updated.replyStyle, updated.talkLevel, updated.typingSpeed, updated.mergeMessages,
    updated.maxBubbles, updated.diveMaxSeconds], ['persona', 2, 12, true, 5, 0]);
  assert.equal((await ben('GET', '/api/whales/behavior')).options.maxBubbles, 2);
  assert.equal((await outsider('GET', privateBehavior)).options.replyStyle, 'natural');
  await ben('POST', '/api/whales/typing', { typing: true, draft: '不可上传' }, 400);
  await ben('POST', '/api/whales/typing', { typing: true });
  assert.equal((await outsider('GET', '/api/messages')).replyStatus, '');
  await ben('PUT', '/api/whales/spending/rates', { model: 'model-b', endpoint: customEndpoint,
    currency: 'CNY', input: 1, cached: 0.1, output: 2 });
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jH9sAAAAASUVORK5CYII=', 'base64');
  await ben('POST', '/api/messages', { clientId: 'auto-sticker', text: '测试收藏表情', image: image.toString('base64') });
  const sticker = await eventually(async () => (await ben('GET', '/api/whales/stickers?scope=private')).stickers[0]);
  assert.equal(sticker.scope, '私聊');
  assert.equal(sticker.label, '练习挥手');
  assert.deepEqual(await ben('GET', sticker.url), image);
  await outsider('GET', sticker.url, undefined, 404);
  await outsider('PUT', `/api/whales/stickers/${sticker.id}`, { label: '越权改标签' }, 404);
  await ben('PUT', `/api/whales/stickers/${sticker.id}`, { label: '打招呼' });
  assert.equal((await ben('GET', '/api/whales/stickers')).stickers[0].label, '打招呼');
  await ben('POST', '/api/messages', { clientId: 'send-sticker', text: '测试发回表情' });
  const sent = await eventually(async () => (await ben('GET', '/api/messages')).messages.find(message =>
    message.whaleId === second.id && message.attachments.length === 1));
  assert.deepEqual(await ben('GET', sent.attachments[0].url), image);
  const spending = await ben('GET', '/api/whales/spending');
  assert.equal(spending.usdToCny, 6.75);
  assert.equal(spending.total.input, 200);
  assert.equal(spending.total.cached, 40);
  assert.equal(spending.total.output, 50);
  assert.equal(spending.total.costs[0].currency, 'CNY');
  assert.ok(Math.abs(spending.total.costs[0].amount - 0.000264) < 1e-10);
  assert.equal((await outsider('GET', '/api/whales/spending')).total.calls, 0);
  await ben('DELETE', `/api/whales/stickers/${sticker.id}`);
  await ben('GET', sticker.url, undefined, 404);
  assert.deepEqual(await ben('GET', sent.attachments[0].url), image);

  await ben('PUT', '/api/whales/behavior/private', { ownerEmail: 'ben@example.test', ownerTitle: '船长' });
  const modelCalls = calls.length;
  await ben('POST', '/api/messages', { clientId: 'explicit-save-image', text: '你收藏这个当表情包', image: image.toString('base64') });
  const restored = await eventually(async () => (await ben('GET', '/api/whales/stickers')).stickers[0]);
  assert.deepEqual(await ben('GET', restored.url), image);
  await ben('POST', '/api/messages', { clientId: 'explicit-repeat', text: '你收藏呀' });
  await eventually(async () => (await ben('GET', '/api/messages')).messages.find(message => message.text === '这张已经在收藏里啦。'));
  assert.equal((await ben('GET', '/api/whales/stickers')).stickers.length, 1);
  await ben('POST', '/api/messages', { clientId: 'explicit-send', text: '把你收藏的表情包发出来' });
  const sentExplicitly = await eventually(async () => (await ben('GET', '/api/messages')).messages.find(message =>
    message.id > sent.id && message.whaleId === second.id && message.attachments.length === 1));
  assert.equal(sentExplicitly.text, '');
  assert.deepEqual(await ben('GET', sentExplicitly.attachments[0].url), image);
  assert.equal(calls.length, modelCalls);
  await ben('PUT', '/api/whales/behavior/private', { ownerEmail: 'ben@example.test', ownerTitle: '领航员',
    proactive: true, quietSeconds: 5, proactiveProbability: 100, replyProbability: 0 });
  const bubble = await eventually(async () => (await ben('GET', '/api/messages')).messages.find(message =>
    message.whaleId === second.id && message.text === '刚才那张图还挺可爱的。'), 160);
  assert.ok(bubble.id > sentExplicitly.id);
  assert.equal((await ben('GET', '/api/whales/behavior')).options.proactive, false);
  await anna('GET', '/internal/inbox', undefined, 404);
  await server.close();
});
