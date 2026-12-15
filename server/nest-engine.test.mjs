import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaults,
  mealReminder,
  route,
  validLayout,
  newLife,
  plan,
  advance,
  shift,
  replan,
  point,
  world,
  size,
} from './nest-engine.mjs';

test('default furniture has usable approaches and props retain size on rotation', () => {
  const layout = defaults();
  assert.ok(validLayout(layout));
  for (const f of layout) assert.ok(route(layout, newLife(0).pos, f), f.id);
  const cup = layout.at(-1),
    w = size(cup);
  const table = layout.find((f) => f.kind === 'table');
  table.r = 1;
  table.s = 1.1;
  assert.equal(world(layout, cup).y, table.y + cup.x);
  assert.deepEqual(size(cup), w);
});
test('sleep needs actual landing even with repeated requests and delayed frames', () => {
  for (const r of [0, 1, 2, 3]) {
    const layout = defaults(),
      l = newLife(0);
    layout[0].r = r;
    assert.ok(plan(l, layout, 'sleep', 0));
    const { arrive, edge } = l.task;
    advance(l, layout, edge);
    assert.equal(l.task.done, false);
    assert.ok(plan(l, layout, 'sleep', edge));
    assert.equal(l.task.arrive, arrive);
    advance(l, layout, arrive - 1);
    assert.equal(l.history.length, 0);
    assert.equal(l.task.done, false);
    advance(l, layout, arrive);
    assert.deepEqual(l.pos, { x: 165, y: 284 });
    assert.equal(l.task.done, true);
    advance(l, layout, arrive + 5000);
    assert.equal(l.history.length, 1);
  }
});
test('a moved bed invalidates the old path, a removed bed cancels it', () => {
  const layout = defaults(),
    l = newLife(0);
  plan(l, layout, 'sleep', 0);
  advance(l, layout, 150);
  const p = point(l, 150);
  shift(l, 45000);
  layout[0].x = 344;
  replan(l, layout, l.at);
  assert.deepEqual(point(l, l.at), p);
  assert.equal(l.task.done, false);
  advance(l, layout, l.task.arrive);
  assert.equal(l.pos.x, 344);
  layout.shift();
  replan(l, layout, l.at);
  assert.equal(l.task, null);
  assert.match(l.note, /放张床/);
});
test('a barrier blocks sleep, an opening allows a detour', () => {
  const [bed, , , table] = defaults();
  const room = [bed, ...[210, 330, 450, 540].map((y, i) => ({ ...table, id: 'block' + i, x: 405, y, s: 0.88 }))];
  const l = newLife(0);
  l.pos = { x: 700, y: 280 };
  assert.ok(validLayout(room));
  assert.equal(plan(l, room, 'sleep', 0), false);
  assert.match(l.note, /挡/);
  room.pop();
  room.pop();
  assert.ok(plan(l, room, 'sleep', 0));
  assert.ok(l.task.steps.some((p) => p.y > 370));
});
test('offline time accounts for sleep, food and lack of a bed', () => {
  const at = Date.UTC(2026, 1, 3, 15);
  for (const hasBed of [true, false]) {
    const l = newLife(at),
      layout = defaults().slice(hasBed ? 0 : 1);
    l.tired = 89;
    advance(l, layout, at + 4 * 3600000);
    assert.equal(l.task?.action === 'sleep', hasBed);
    assert.equal(l.tired < 89, hasBed);
    advance(l, layout, at + 10 * 3600000);
    assert.ok(l.food < 3);
    if (!hasBed)
      assert.equal(
        l.history.some((h) => h.action === 'sleep'),
        false,
      );
  }
});

test('restoring a bed resumes a pending nap and never counts a cancelled meal', () => {
  const layout = defaults(),
    bed = layout.shift(),
    l = newLife(0);
  plan(l, layout, 'eat', 0);
  advance(l, layout, 12);
  plan(l, layout, 'sleep', 12);
  assert.equal(l.food, 3);
  assert.equal(l.history.length, 0);
  assert.equal(l.retrySleep, true);
  layout.push(bed);
  replan(l, layout, 12);
  assert.equal(l.task.action, 'sleep');
  assert.equal(l.task.done, false);
  advance(l, layout, l.task.arrive);
  assert.equal(l.task.done, true);
  assert.equal(l.history.length, 1);
  assert.equal(l.history[0].action, 'sleep');
});

test('two cups travel separately and the whale drinks at the new table', () => {
  const layout = defaults();
  const cup = layout.at(-1),
    table = layout[3];
  const other = { ...cup, id: 'extra', x: 10, y: -25 };
  layout.push(other);
  const sizeBefore = size(other);
  table.r = 1;
  table.s = 1.1;
  assert.ok(validLayout(layout));
  assert.equal(world(layout, other).y, table.y + 10);
  assert.equal(world(layout, cup).y, table.y + 77);
  table.s = 1;
  assert.deepEqual(size(other), sizeBefore);
  const still = world(layout, cup);
  const second = { ...table, id: 'second', x: 265, y: 502, r: 0 };
  layout.push(second);
  other.parent = second.id;
  assert.ok(validLayout(layout));
  assert.deepEqual(world(layout, cup), still);
  const life = newLife(0);
  assert.ok(plan(life, layout, 'drink', 0, other.id));
  advance(life, layout, life.task.arrive - 1);
  assert.equal(life.history.length, 0);
  advance(life, layout, life.task.arrive);
  const target = world(layout, other);
  assert.ok(Math.hypot(life.pos.x - target.x, life.pos.y - target.y) <= 99);
  assert.equal(life.history[0].action, 'drink');
});

test('an impassable barrier stays effective overnight and a custom character keeps its own suit', () => {
  const at = Date.UTC(2026, 11, 12, 15);
  const [bed, wardrobe, , table] = defaults();
  const room = [
    bed,
    wardrobe,
    ...[210, 330, 450, 540].map((y, i) => ({ ...table, id: 'b' + i, x: 405, y, s: 0.88 })),
  ];
  assert.ok(validLayout(room));
  for (const custom of [false, true]) {
    const life = newLife(at);
    life.tired = 95;
    life.pos = { x: 700, y: 280 };
    advance(life, room, at + 8 * 3600000, custom);
    assert.equal(life.tired, 100);
    assert.equal(life.outfit, custom ? 0 : 1);
    assert.ok(life.history.every((event) => event.action !== 'sleep'));
    assert.match(life.note, /挡/);
  }
});

test('one meal roll survives device sync, repeated taps and losing the chair', () => {
  const layout = defaults();
  for (const seed of [1, 1000]) {
    const life = newLife(0);
    life.mealSeed = seed;
    const other = structuredClone(life);
    const origin = life.pos;
    for (const l of [life, other]) plan(l, layout, 'eat', 0, '', 0, { inPlace: true });
    assert.deepEqual(life.task, other.task);
    assert.equal(!!life.task.seat, seed === 1);
    const { arrive, pickup } = life.task;
    plan(life, layout, 'eat', 1);
    assert.equal(life.task.arrive, arrive);
    if (seed === 1) {
      advance(other, layout, pickup + 1);
      assert.equal(other.food, 3);
      replan(other, layout.filter((f) => f.kind !== 'chair'), pickup + 1);
      assert.equal(other.task.seat, '');
      assert.equal(other.food, 3);
    }
    advance(life, layout, arrive);
    assert.equal(life.food, 2);
    assert.deepEqual(life.pos, seed === 1 ? { x: 555, y: 310 } : origin);
    assert.equal(life.history.length, 1);
  }
});

test('hunger takes priority and distinguishes missing food, missing bowl and blocked access', () => {
  const layout = defaults();
  const life = newLife(0);
  life.hunger = 64;
  life.tired = 90;
  life.food = 0;
  assert.match(mealReminder(life, layout), /添点饭/);
  life.food = 1;
  assert.match(mealReminder(life, []), /放个饭碗/);
  const blocked = [{ ...layout[3], s: 1.5, y: 440 }, { ...layout[8], x: 0, y: 0 }];
  assert.equal(plan(life, blocked, 'eat', 0), false);
  assert.match(mealReminder(life, blocked), /挪/);
  advance(life, layout, life.next);
  assert.equal(life.task.action, 'eat');
  advance(life, layout, life.task.arrive);
  assert.equal(life.food, 0);
  assert.equal(mealReminder(life, layout), '');
});

test('watering approaches from the open side, even with a rotated or scaled pot', () => {
  for (const x of [55, 845]) for (const r of [0, 1, 2, 3]) {
    const plant = { ...defaults()[5], r, s: 1.4, x };
    const life = newLife(0);
    plan(life, [plant], 'water', 0);
    advance(life, [plant], life.task.arrive);
    assert.ok(Math.abs(life.pos.x - plant.x) >= 90);
    assert.ok(Math.abs(life.pos.y - plant.y) <= 24);
    assert.equal(life.pos.x > plant.x, x === 55);
  }
});

test('indoor pace slows with a bowl, and does not stretch the final seat hop', () => {
  const life = newLife(0), layout = defaults();
  plan(life, layout, 'eat', 0, 'bowl', 0, { seated: true });
  const { steps, pickup, edge, arrive } = life.task;
  assert.ok(pickup > 0 && pickup < edge);
  for (let i = 1; i < steps.length && steps[i].t <= edge; i++) {
    const a = steps[i - 1], b = steps[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) {
      assert.equal(a.t, life.task.reach);
      assert.equal(b.t, pickup);
      assert.equal(pickup - a.t, 1250);
    } else assert.equal(b.t - a.t, Math.ceil(length * (a.t >= pickup ? 15 : 13)));
  }
  assert.equal(arrive - edge, 700);
});

test('all meal routes pause to take the bowl, then return it without spending a second portion', () => {
  for (const handed of [true, false]) for (const seated of [true, false]) {
    const life = newLife(0), layout = defaults(), home = life.pos;
    life.food = 1;
    assert.ok(plan(life, layout, 'eat', 0, 'bowl', 0, { handed, seated, inPlace: true }));
    const { reach, pickup, arrive, until } = life.task;
    assert.equal(reach === 0, handed);
    assert.deepEqual(point(life, reach), point(life, pickup));
    if (!handed) assert.notDeepEqual(point(life, reach), home);
    if (!seated) assert.deepEqual(point(life, arrive), home);
    advance(life, layout, pickup - 1);
    assert.equal(life.food, 1);
    advance(life, layout, arrive);
    assert.equal(life.food, 0);
    advance(life, layout, until);
    assert.equal(life.task.returning, true);
    advance(life, layout, life.task.arrive);
    assert.equal(life.task, null);
    assert.equal(life.food, 0);
    assert.equal(life.history.length, 1);
  }
});

test('pausing during pickup freezes the hands and cancelling leaves a full bowl', () => {
  const life = newLife(0), layout = defaults();
  plan(life, layout, 'eat', 0, 'bowl');
  const { reach, pickup } = life.task;
  advance(life, layout, reach + 300);
  shift(life, 60000);
  assert.equal(life.task.reach, reach + 60000);
  assert.equal(life.task.pickup, pickup + 60000);
  plan(life, layout, 'stand', life.at);
  assert.equal(life.food, 3);
  assert.deepEqual(life.history, []);
});
