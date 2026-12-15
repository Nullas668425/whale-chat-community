import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createModelWorker } from './community-model.mjs';
import { createStore } from './storage.mjs';
import { get, defaults, validLayout, advance, newLife, plan } from './nest-engine.mjs';

const uid = () => randomBytes(16).toString('hex');
function setup(t) {
  const store = createStore(':memory:', randomBytes(32));
  t.after(() => store.close());
  const data = store.community;
  const account = (name) =>
    store.createAccount({
      email: name + '@example.test',
      displayName: name,
      passwordHash: 'fixture',
      role: 'owner',
    }).id;
  const owner = account('owner');
  const id = data.saveWhale(owner, { name: '鲸', persona: '' }).id;
  const start = Date.UTC(2026, 11, 12, 2);
  const device = (actor = owner, group = 0) => {
    const session = uid();
    return (op, fields = {}, ms = 0) =>
      data.rooms.request(id, actor, group, { id: uid(), session, op, ...fields }, start + ms);
  };
  return { store, data, id, owner, device, start };
}
test('two editors pause globally, merge independent changes and resume only once', (t) => {
  const { device } = setup(t),
    pc = device(),
    phone = device(),
    watch = device();
  pc('act', { action: 'sleep' });
  const a = pc('begin', {}, 150),
    b = phone('begin', {}, 200);
  assert.equal(a.paused, true);
  assert.deepEqual(a.life.pos, b.life.pos);
  get(a.layout, 'bed').x = 312;
  get(b.layout, 'table').color = 5;
  assert.equal(pc('save', { layout: a.layout }, 5000).paused, true);
  assert.ok(watch('act', { action: 'eat' }, 6000).error);
  const result = phone('save', { layout: b.layout }, 8000);
  assert.equal(result.paused, false);
  assert.equal(get(result.layout, 'table').color, 5);
  assert.equal(get(result.layout, 'bed').x, 312);
  assert.equal(result.life.task.done, false);
  assert.equal(result.life.history.length, 0);
  const next = watch('sync', {}, 16000);
  assert.equal(next.life.task.done, true);
  assert.equal(next.life.pos.x, 312);
  assert.equal(next.life.history.length, 1);
});
test('per-item resolution and editor disconnect do not discard saved changes', (t) => {
  const { device } = setup(t),
    a = device(),
    b = device();
  const first = a('begin'),
    second = b('begin');
  get(first.layout, 'bed').color = 3;
  get(second.layout, 'bed').color = 5;
  get(second.layout, 'rug').style = 1;
  a('save', { layout: first.layout });
  const conflict = b('save', { layout: second.layout });
  assert.equal(conflict.conflicts[0].id, 'bed');
  assert.equal(conflict.editing, true);
  const merged = b('save', { layout: second.layout, picks: { bed: 'saved' }, revision: conflict.revision });
  assert.equal(get(merged.layout, 'bed').color, 3);
  assert.equal(get(merged.layout, 'rug').style, 1);
  a('begin', {}, 1000);
  assert.equal(b('sync', {}, 30999).paused, true);
  const expired = b('sync', {}, 31001);
  assert.equal(expired.paused, false);
  assert.equal(expired.life.food, 3);
  assert.equal(a('save', { layout: first.layout }, 32000).editing, false);
});
test('guest gifts and retry are isolated from stock, sleeping and access rules', (t) => {
  const { device, store, data, owner, id, start } = setup(t),
    pc = device();
  const visitor = store.createAccount({
    email: 'visitor@example.test',
    displayName: 'Private visitor',
    role: 'member',
    passwordHash: 'fixture',
  }).id;
  const group = store.createGroup('QA', owner);
  data.invite(group.id, id, owner);
  const invitation = store.invite(group.id, { id: owner }, 'visitor@example.test', owner);
  store.respondInvitation(invitation.id, visitor, true);
  const guest = device(visitor, group.id);
  assert.throws(() => guest('begin'), /denied/);
  assert.throws(() => guest('act', { action: 'refill' }), /denied/);
  const gift = { action: 'feed', id: uid() };
  const l = guest('act', gift).life;
  assert.equal(l.food, 3);
  assert.equal(l.hunger, 0);
  assert.deepEqual(guest('act', gift).life, l);
  assert.match(data.rooms.memory(id, start), /吃饭/);
  assert.doesNotMatch(data.rooms.memory(id, start), /Private|visitor|主人投喂|群友投喂/);
  pc('act', { action: 'sleep' });
  const bedtime = guest('act', { action: 'fun' }, 5000);
  assert.match(bedtime.error, /休息/);
  assert.equal(bedtime.life.task.done, true);
  pc('act', { action: 'stand' }, 6000);
  for (let i = 0; i < 5; i++) assert.equal(guest('act', { action: 'poke' }, 6000).poked, true);
  assert.match(guest('act', { action: 'poke' }, 6000).error, /稍后/);
  const worker = createModelWorker(store, { endpoints: new Set() });
  const visitorSync = worker.studio(id, visitor, group.id, { op: 'sync', session: uid(), id: uid() });
  assert.equal(visitorSync.speech, undefined);
  data.remove(group.id, id, owner);
  assert.throws(() => guest('sync', {}, 7000), /denied/);
});
test('automatic meals and restarted reads cannot double spend', (t) => {
  const { device } = setup(t),
    a = device(),
    b = device();
  a('sync');
  const at = 8 * 3600000;
  const s = a('sync', {}, at);
  assert.equal(s.life.food, 2);
  assert.deepEqual(b('sync', {}, at).life, s.life);
  assert.equal(a('sync', {}, 24 * 3600000 * 8).life.food, 0);
});
test('table attachments merge in relative coordinates and reject bad or orphan props', (t) => {
  const { device } = setup(t),
    a = device(),
    b = device();
  const x = a('begin').layout,
    y = b('begin').layout;
  get(x, 'table').x -= 30;
  get(y, 'cup').x = 87;
  a('save', { layout: x });
  const s = b('save', { layout: y });
  assert.equal(get(s.layout, 'table').x, 668);
  assert.equal(get(s.layout, 'cup').x, 87);
  assert.equal(validLayout(s.layout.filter((f) => f.id !== 'table')), false);
  assert.equal(validLayout([...s.layout, { kind: 'bed' }]), false);
  assert.equal(validLayout([...s.layout, get(s.layout, 'bed')]), false);
});
test('all furniture actions require arrival, interrupted actions do not count', () => {
  for (const f of defaults()) {
    const layout = defaults(),
      life = newLife(0);
    const action = {
      bed: 'sleep',
      wardrobe: 'dress',
      table: 'write',
      book: 'read',
      rug: 'play',
      plant: 'water',
      chair: 'sit',
      bowl: 'eat',
      cup: 'drink',
      lamp: 'light',
    }[f.id];
    assert.ok(plan(life, layout, action, 0, f.id, 1));
    advance(life, layout, life.task.arrive - 1);
    assert.deepEqual(life.history, []);
    advance(life, layout, life.task.arrive);
    assert.equal(life.history[0].action, action);
    if (action === 'dress') assert.equal(life.outfit, 1);
    if (action === 'light') assert.deepEqual(life.lamps, ['lamp']);
  }
});

test('layout and active sleep survive a database reopen and a legacy import', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'nest-upgrade-'));
  const key = randomBytes(32),
    path = join(dir, 'room.sqlite');
  let store = createStore(path, key);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const owner = store.createAccount({
    email: 'room@example.test',
    displayName: 'QA',
    role: 'owner',
    passwordHash: 'test',
  }).id;
  const whale = store.community.saveWhale(owner, { name: '海', persona: '' }).id;
  const session = uid();
  const run = (op, ms, fields = {}) =>
    store.community.rooms.request(whale, owner, 0, { op, id: uid(), session, ...fields }, ms);
  const layout = run('begin', 1).layout;
  get(layout, 'bed').color = 4;
  run('save', 50, { layout });
  run('act', 100, { action: 'sleep' });
  store.close();
  store = createStore(path, key);
  const result = run('sync', 10000);
  assert.equal(result.life.task.done, true);
  assert.equal(result.life.history.length, 1);
  store.community.setNest(owner, { version: 1, actions: { stand: [] } });
  const next = run('sync', 20000);
  assert.deepEqual(next.layout, layout);
  assert.match(run('act', 21000, { action: 'dress', choice: 1 }).error, /原装/);
  assert.equal(next.life.history.length, 1);
});

test('changing scenery preserves the wardrobe, custom outfits change at the cabinet, reset restores it', t => {
  const {data, owner, device} = setup(t);
  const run=device();
  data.setNest(owner,{version:2,background:'room'});
  const suit = run('act',{action:'dress',choice:2});
  assert.equal(suit.life.task.choice,2);
  assert.equal(run('sync',{},11000).life.outfit,2);
  data.setNest(owner,{version:2,role:'cat',actions:{stand:[]},outfits:[{name:'winter'}]});
  assert.equal(run('sync',{},11500).life.outfit,0);
  run('act',{action:'dress',choice:1},12000);
  assert.equal(run('sync',{},24000).life.outfit,1);
  data.setNest(owner,null);
  assert.equal(run('act',{action:'dress',choice:2},25000).life.task.choice,2);
});

test('owner pokes speak in character, coalesce while pending, and bill only one completion', async (t) => {
  const { store, data, id, owner } = setup(t);
  const endpoint = 'https://example.test/v1/chat/completions';
  const session = uid();
  const connection = { endpoint, apiKey: 'fixture', model: 'mock' };
  const requests = [];
  let finish;
  const worker = createModelWorker(store, { endpoints: new Set([endpoint]) }, async (model, messages) => {
    requests.push({ model, messages });
    return new Promise((resolve) => { finish = resolve; });
  });
  const run = (op, fields = {}) => worker.studio(id, owner, 0, { op, session, id: uid(), speak: true, ...fields });
  const poke = { action: 'poke', id: uid() };
  assert.match(run('act', { action: 'poke' }).feedback, /模型/);
  data.saveModel(owner, connection);
  data.saveWhale(owner, { name: '鲸', persona: '爱潜水' });
  assert.equal(run('act', { action: 'poke', speak: false }).thinking, undefined);
  assert.equal(requests.length, 0);
  assert.equal(run('act', poke).thinking, true);
  assert.equal(run('act', poke).poked, undefined);
  assert.equal(run('act', { action: 'poke' }).thinking, true);
  assert.equal(requests.length, 1);
  assert.match(requests[0].messages[0].content, /爱潜水/);
  assert.match(requests[0].messages[0].content, /饱腹/);
  assert.equal(requests[0].model.apiKey, connection.apiKey);
  finish({ text: '鲸：海浪都被你戳醒了！', usage: { prompt_tokens: 12, completion_tokens: 7 } });
  await new Promise(setImmediate);
  assert.equal(run('sync').speech, '海浪都被你戳醒了！');
  assert.equal(run('act', { action: 'poke' }).speech, '海浪都被你戳醒了！');
  assert.equal(data.behavior.spending(owner, connection).total.calls, 1);
  assert.equal(data.behavior.spending(owner, connection).total.output, 7);
  assert.equal(store.listConversation({ conversationType: 'private', conversationId: 'account:' + owner, limit: 5 }).messages.length, 0);
  await worker.stop();
});

test('a failed poke never invents speech or exposes provider details', async (t) => {
  const { store, data, id, owner } = setup(t);
  const endpoint = 'https://example.test/v1/chat/completions';
  data.saveModel(owner, { endpoint, apiKey: 'fixture', model: 'mock' });
  const worker = createModelWorker(store, { endpoints: new Set([endpoint]) }, async () => { throw Error('secret'); });
  const run = (op) => worker.studio(id, owner, 0, { id: uid(), session: uid(), op, action: 'poke', speak: true });
  assert.equal(run('act').thinking, true);
  await new Promise(setImmediate);
  const result = run('sync');
  assert.equal(result.speech, undefined);
  assert.match(result.feedback, /没有收到模型回复/);
  assert.doesNotMatch(result.feedback, /secret/);
  assert.equal(run('sync').feedback, undefined);
  await worker.stop();
});

test('hungry owner gets a private reminder, then refilling schedules one meal', (t) => {
  const { data, id, device, start } = setup(t);
  const run = device();
  run('sync');
  const hour = 3600000;
  let now = 30 * hour;
  for (; now < 60 * hour; now += hour) {
    const { life } = run('sync', {}, now);
    if (life.hunger >= 64 && !life.food && life.task?.action !== 'sleep') break;
  }
  assert.ok(now < 60 * hour);
  assert.match(data.rooms.memory(id, start + now, true), /添饭/);
  assert.doesNotMatch(data.rooms.memory(id, start + now), /添饭/);
  const result = run('act', { action: 'refill' }, now);
  assert.equal(result.life.task.action, 'eat');
  assert.equal(result.life.food, 3);
  const eaten = run('sync', {}, result.life.task.arrive - start);
  assert.equal(eaten.life.food, 2);
  assert.ok(eaten.life.hunger < 64);
  assert.doesNotMatch(data.rooms.memory(id, eaten.now, true), /添饭/);
});
