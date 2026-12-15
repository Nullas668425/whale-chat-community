import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from './storage.mjs';
import { validateBehavior } from './community-behavior.mjs';
import { bubbles, replyInstruction } from './community-turns.mjs';
import { createModelWorker } from './community-model.mjs';
import { setTimeout as wait } from 'node:timers/promises';

const endpoint = 'https://provider.example/v1/chat/completions';
function setup(t, options = {}, file = ':memory:') {
  const key = randomBytes(32);
  let store = createStore(file, key);
  const id = store.createAccount({
    email: 'chat@example.test',
    passwordHash: 'fixture',
    displayName: 'A',
    role: 'owner',
  }).id;
  const whale = store.community.saveWhale(id, { name: '汐灯', persona: '爱读书' });
  const model = { endpoint, model: 'fixture', apiKey: 'dummy' };
  store.community.saveModel(id, model);
  const prefs = validateBehavior(options, true);
  store.community.behavior.saveOptions(id, prefs, true);
  const conversation = { conversationType: 'private', conversationId: 'account:' + id };
  function send(text, at, clientId = 'm' + at) {
    return store.addMessage({ ...conversation, text, clientId, role: 'user', senderAccountId: id }, (m) =>
      store.community.onMessage(m, id, null, [], null, at),
    );
  }
  t.after(() => store.close());
  return {
    id,
    whale,
    model,
    prefs,
    send,
    get store() {
      return store;
    },
    get turns() {
      return store.community.turns;
    },
    restart() {
      store.close();
      store = createStore(file, key);
      store.community.resetInterrupted();
    },
    history() {
      return store
        .listConversation({ ...conversation, limit: 100 })
        .messages.filter((m) => m.role === 'assistant')
        .map((m) => m.text);
    },
  };
}
const epoch = Date.parse('2026-12-12T19:52:21+08:00');
test('19:52 replay: the old dive cannot skip the greeting or follow-up', (t) => {
  const f = setup(t, { diveMinSeconds: 62, diveMaxSeconds: 62, maxWakesPerMinute: 3 });
  for (const [s, offset] of [
    ['1', 0],
    ['你好呀', 17000],
    ['？', 60000],
  ]) {
    const at = epoch + offset;
    const m = f.send(s, at);
    assert.equal(f.turns.takeJob(at + 1500), undefined);
    const j = f.turns.takeJob(at + 3100);
    assert.equal(j.messageId, m.id);
    f.turns.stage(j, '收到' + s, f.prefs, at + 3100);
    f.turns.flush(f.store, at + 7000);
  }
  assert.deepEqual(f.history(), ['收到1', '收到你好呀', '收到？']);
  f.store.community.queueWarmup(epoch + 360000);
  assert.equal(f.turns.takeJob(epoch + 360000), undefined);
});

test('typing only delays a sent message, expires and cannot move the 15s cap', (t) => {
  const f = setup(t);
  f.turns.typing(f.id, epoch);
  assert.equal(f.turns.takeJob(epoch + 5000), undefined);
  const first = f.send('我跟你说', epoch);
  assert.equal(f.turns.takeJob(epoch + 4000), undefined);
  const last = f.send('今天好有意思', epoch + 4100);
  f.turns.typing(f.id, epoch + 6700);
  assert.equal(f.turns.takeJob(epoch + 8500), undefined);
  f.turns.typing(f.id, epoch + 9000);
  f.turns.typing(f.id, epoch + 12000);
  f.turns.typing(f.id, epoch + 14500);
  assert.equal(f.turns.takeJob(epoch + 14999), undefined);
  const job = f.turns.takeJob(epoch + 15000);
  assert.equal(job.firstMessage, first.id);
  assert.equal(job.messageId, last.id);
  assert.equal(f.turns.recent(f.whale.id, epoch + 15000), 1);
});

test('ten turns plus queued input, restarts retain one reply and an exact bubble cursor', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'turns-test-'));
  const f = setup(t, {}, path.join(dir, 'chat.db'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));
  for (let i = 0; i < 10; i++) {
    const at = epoch + 4000 * i;
    const m = f.send('早安', at);
    const j = f.turns.takeJob(at + 3000);
    assert.equal(j.messageId, m.id);
    f.turns.finish(j.id, 'done', at + 3400);
  }
  f.send('十一轮', epoch + 40000);
  f.send('十一轮', epoch + 40000);
  assert.equal(f.turns.takeJob(epoch + 46000), undefined);
  assert.match(f.turns.progress(f.id, null, epoch + 46000), /排队/);
  f.restart();
  const last = f.send('还有', epoch + 50000);
  assert.equal(f.turns.takeJob(epoch + 62999), undefined);
  const job = f.turns.takeJob(epoch + 63000);
  assert.equal(job.messageId, last.id);
  assert.equal(f.turns.recent(f.whale.id, epoch + 63000), 10);
  f.turns.stage(job, '一\n二\n三\n四\n五', f.prefs, epoch + 63000);
  f.turns.flush(f.store, epoch + 66000);
  assert.deepEqual(f.history(), ['一']);
  f.restart();
  for (let i = 1; i <= 5; i++) f.turns.flush(f.store, epoch + 66000 + i * 3000);
  assert.deepEqual(f.history(), ['一', '二', '三', '四', '五']);
  assert.equal(f.turns.takeJob(epoch + 150000), undefined);
});

test('continue, stop and change of topic only affect unreleased bubbles', (t) => {
  const f = setup(t);
  f.send('说个故事', epoch);
  const j = f.turns.takeJob(epoch + 3100);
  f.turns.stage(j, '开头\n中间\n结尾', f.prefs, epoch + 3100);
  f.turns.flush(f.store, epoch + 5000);
  f.send('然后呢？', epoch + 5200);
  f.turns.flush(f.store, epoch + 7100);
  f.send('停', epoch + 7200);
  f.turns.flush(f.store, epoch + 10200);
  assert.deepEqual(f.history(), ['开头', '中间']);
  assert.equal(f.turns.takeJob(epoch + 14000), undefined);
  f.send('再讲一个', epoch + 15000);
  const old = f.turns.takeJob(epoch + 18000);
  f.send('今天心情不太好', epoch + 18900);
  assert.equal(f.turns.active(old.id), false);
  assert.equal(f.turns.stage(old, '过期回复', f.prefs, epoch + 19000), false);
  const fresh = f.turns.takeJob(epoch + 22500);
  f.turns.stage(fresh, '怎么啦\n今天过得好吗', f.prefs, epoch + 23000);
  f.turns.flush(f.store, epoch + 25000);
  f.send('啊？', epoch + 25100);
  const follow = f.turns.takeJob(epoch + 29000);
  assert.deepEqual(JSON.parse(follow.interruptedDraft), ['今天过得好吗']);
  assert.deepEqual(f.history(), ['开头', '中间', '怎么啦']);
  assert.equal(f.turns.takeJob(epoch + 30000), undefined);
});

test('style bounds and natural segmentation, no forced filler', () => {
  const p = validateBehavior({ replyStyle: 'lively', talkLevel: 2, minBubbles: 2, maxBubbles: 2 }, true);
  assert.match(replyInstruction(p), /活泼/);
  assert.deepEqual(bubbles('汐灯：在呢。\n在呢。\n你说\n我听着', '汐灯', p), ['在呢。', '你说\n我听着']);
  assert.deepEqual(bubbles('好。接着讲！', '汐灯', p), ['好。', '接着讲！']);
  assert.deepEqual(bubbles('好', '汐灯', p), ['好']);
  for (const candidate of [
    { minBubbles: 4, maxBubbles: 2 },
    { typingSpeed: 0 },
    { replyStyle: 'bad' },
    { talkLevel: 5 },
    { maxBubbles: 6 },
  ])
    assert.throws(() => validateBehavior(candidate, true), /invalid/);
  assert.equal(validateBehavior({}).maxBubbles, 2);
});

test(
  'one merged generation, accurate usage, failure feedback and successful retry',
  { timeout: 20000 },
  async (t) => {
    const f = setup(t, { typingSpeed: 20 });
    const calls = [];
    f.store.community.behavior.saveRates(f.id, f.model, { currency: 'CNY', input: 1, cached: 0.1, output: 2 });
    const worker = createModelWorker(f.store, { endpoints: new Set([endpoint]) }, async (_c, m) => {
      calls.push(m);
      if (m.at(-1).content === '失败') throw new Error('mock timeout');
      return { text: '一\n二\n三\n四\n五', usage: { prompt_tokens: 100, completion_tokens: 20 } };
    });
    worker.start();
    async function until(cond) {
      for (let i = 0; i < 65; i++) {
        if (cond()) return;
        await wait(100);
      }
      assert.fail('timeout');
    }
    try {
      const at = Date.now() - 6000;
      f.send('我跟你说', at);
      f.send('今天有件事', at + 500);
      f.send('很开心', at + 1000);
      await until(() => f.history().length === 5);
      assert.equal(calls.length, 1);
      assert.deepEqual(
        calls[0].slice(-3).map((m) => m.content),
        ['我跟你说', '今天有件事', '很开心'],
      );
      assert.deepEqual(f.history(), ['一', '二', '三', '四', '五']);
      assert.deepEqual(f.store.community.behavior.spending(f.id, f.model).total.costs, [
        { currency: 'CNY', amount: 0.00014 },
      ]);
      f.send('失败', Date.now() - 4000);
      await until(() => f.turns.progress(f.id).includes('失败'));
      f.send('重试', Date.now() - 3500);
      await until(() => f.history().length > 5);
      assert.equal(calls.length, 3);
      assert.equal(f.store.community.behavior.spending(f.id, f.model).total.missingUsage, 1);
    } finally {
      await worker.stop();
    }
  },
);
test('0, 2, 5 seconds merge while separate turns respect an explicit opt-out', (t) => {
  const f = setup(t);
  const first = f.send('我跟你说', epoch);
  assert.equal(f.turns.takeJob(epoch + 1999), undefined);
  f.send('今天遇到件事', epoch + 2000);
  assert.equal(f.turns.takeJob(epoch + 4999), undefined);
  const last = f.send('差点笑死', epoch + 5000);
  assert.equal(f.turns.takeJob(epoch + 6999), undefined);
  const combined = f.turns.takeJob(epoch + 8000);
  assert.equal(combined.messageId, last.id);
  assert.equal(combined.firstMessage, first.id);
  f.turns.finish(combined.id, 'done', epoch + 8200);
  f.store.community.behavior.saveOptions(f.id, validateBehavior({ mergeMessages: false }, true), true);
  const a = f.send('好啊', epoch + 8500);
  const b = f.send('对了', epoch + 8600);
  const j = f.turns.takeJob(epoch + 8600);
  assert.equal(j.messageId, a.id);
  assert.match(f.turns.progress(f.id, null, epoch + 8700), /正在输入/);
  f.turns.finish(j.id, 'done', epoch + 9000);
  assert.equal(f.turns.takeJob(epoch + 9200).messageId, b.id);
});
