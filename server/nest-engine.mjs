// Room coordinates are independent of screen pixels. A point is the character's feet.
export const types = {
  bed: [240, 126, '床', 'sleep'],
  wardrobe: [125, 76, '衣柜', 'dress'],
  rug: [244, 128, '地毯', 'play'],
  chair: [92, 76, '椅子', 'sit'],
  table: [225, 100, '书桌', 'write'],
  plant: [60, 48, '盆栽', 'water'],
  cup: [32, 24, '水杯', 'drink'],
  book: [50, 28, '书本', 'read'],
  lamp: [42, 32, '台灯', 'light'],
  bowl: [42, 28, '饭碗', 'eat'],
};
export const props = ['book', 'lamp', 'cup', 'bowl'];
export const outfits = ['日常装', '星月睡衣', '海风休闲装'];
export const labels = {
  sleep: '睡觉',
  dress: '换装',
  play: '玩耍',
  sit: '坐下',
  water: '浇水',
  write: '写字',
  read: '看书',
  drink: '喝水',
  light: '开关灯',
  eat: '吃饭',
  stand: '休息',
  walk: '散步',
  poke: '摸头',
  feed: '投喂',
  fun: '陪玩',
};
export function defaults() {
  return [
    ['bed', 165, 284],
    ['wardrobe', 785, 240],
    ['rug', 384, 449],
    ['table', 698, 438],
    ['chair', 555, 310],
    ['plant', 86, 472],
    ['lamp', -81, -19],
    ['book', -33, 7],
    ['bowl', 22, 12],
    ['cup', 77, -8],
  ].map(([kind, x, y], i) => ({
    id: kind,
    kind,
    x,
    y,
    r: 0,
    s: 1,
    color: [0, 1, 2, 1, 0, 3, 4, 2, 0, 3][i],
    style: 0,
    parent: props.includes(kind) ? 'table' : '',
  }));
}
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
export const get = (layout, id) => layout.find((f) => f.id === id);
export function size(f) {
  const [w, h] = types[f.kind];
  return (f.r % 2 ? [h, w] : [w, h]).map((n) => n * f.s);
}
export function rotate(x, y, r) {
  return [
    { x, y },
    { x: -y, y: x },
    { x: -x, y: -y },
    { x: y, y: -x },
  ][(r + 4) % 4];
}
export function world(layout, f) {
  if (!f.parent) return f;
  const table = get(layout, f.parent);
  const p = rotate(f.x, f.y, table.r);
  return { ...f, x: table.x + p.x, y: table.y + p.y, r: (f.r + table.r) % 4 };
}
export function fit(f, table) {
  const [w, h] = size(f);
  const [a, b] = table ? types.table.slice(0, 2).map((n) => n * table.s) : [900, 430];
  const [cx, cy] = table ? [0, 0] : [450, 375];
  f.x = clamp(f.x, cx - (a - w) / 2, cx + (a - w) / 2);
  f.y = clamp(f.y, cy - (b - h) / 2, cy + (b - h) / 2);
  return f;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function obstacles(layout) {
  return layout
    .filter((f) => !f.parent && f.kind !== 'rug')
    .map((f) => {
      const [w, h] = size(f);
      return { id: f.id, x: f.x, y: f.y, w: w / 2 + 24, h: h / 2 + 18 };
    });
}
function free(blocks, p, except) {
  return (
    p.x >= 30 &&
    p.x <= 870 &&
    p.y >= 180 &&
    p.y <= 570 &&
    !blocks.some((b) => b.id !== except && Math.abs(p.x - b.x) < b.w && Math.abs(p.y - b.y) < b.h)
  );
}
function nearest(blocks, p) {
  if (free(blocks, p)) return p;
  let best,
    d = Infinity;
  for (let y = 180; y <= 570; y += 10)
    for (let x = 30; x <= 870; x += 10) {
      const delta = (x - p.x) ** 2 + (y - p.y) ** 2;
      if (delta < d && free(blocks, { x, y })) {
        best = { x, y };
        d = delta;
      }
    }
  return best;
}
export function validLayout(layout) {
  if (!Array.isArray(layout) || layout.length > 56) return false;
  const ids = new Set();
  for (const f of layout) {
    if (
      !f ||
      typeof f.id !== 'string' ||
      !/^[a-z0-9_-]{1,42}$/.test(f.id) ||
      ids.has(f.id) ||
      typeof f.kind !== 'string' ||
      !Object.hasOwn(types, f.kind) ||
      typeof f.parent !== 'string' ||
      ![f.x, f.y, f.s].every(Number.isFinite) ||
      f.s < 0.7 ||
      f.s > 1.5 ||
      ![0, 1, 2, 3].includes(f.r) ||
      ![0, 1, 2, 3, 4, 5].includes(f.color) ||
      ![0, 1].includes(f.style) ||
      Object.keys(f).some((k) => !['id', 'kind', 'x', 'y', 's', 'r', 'color', 'style', 'parent'].includes(k))
    )
      return false;
    ids.add(f.id);
  }
  for (const f of layout) {
    const table = get(layout, f.parent);
    if (f.parent && (table?.kind !== 'table' || !props.includes(f.kind))) return false;
    const fixed = fit({ ...f }, table);
    if (dist(f, fixed) > 0.01) return false;
    if (f.kind === 'rug') continue;
    const [w, h] = size(f);
    for (const other of layout) {
      if (other === f || other.parent !== f.parent || other.kind === 'rug') continue;
      const [a, b] = size(other);
      if (Math.abs(f.x - other.x) < (w + a) / 2 - 0.01 && Math.abs(f.y - other.y) < (h + b) / 2 - 0.01)
        return false;
    }
  }
  return !!nearest(obstacles(layout), { x: 430, y: 390 });
}

// Search the entire connected floor, then choose the nearest usable approach to the target.
// Cache repeated journeys during one offline catch-up, never across layout changes.
const journeys = new WeakMap();
export function route(layout, from, target) {
  const cache = journeys.get(layout);
  if (!cache) return search(layout, from, target);
  const key = from.x + '_' + from.y + '_' + target.id;
  if (!cache.has(key)) cache.set(key, search(layout, from, target));
  return cache.get(key);
}
function search(layout, from, target) {
  const blocks = obstacles(layout);
  const start = nearest(blocks, from);
  if (!start || !target) return null;
  const obj = world(layout, target);
  const base = target.parent ? get(layout, target.parent) : target;
  const [w, h] = size(base);
  const top = base.kind === 'rug';
  const seats = base.kind === 'bed' || base.kind === 'chair';
  const grid = (p) => ({ x: Math.round(p.x / 10) * 10, y: Math.round(p.y / 10) * 10 });
  const points = [];
  if (target.kind === 'bowl') {
    // Approach beside the bowl so that the character's outstretched hands can meet it.
    const lift = target.parent ? rotate(0, -36 * base.s, base.r) : { x: 0, y: 0 };
    const bowl = { x: obj.x + lift.x, y: obj.y + lift.y };
    for (const offset of [60, 45, 25]) {
      for (const sign of [-1, 1]) {
        const p = grid({ x: bowl.x + sign * offset, y: Math.max(bowl.y + 62, base.y + h / 2 + 23) });
        if (free(blocks, p) && dist(p, obj) <= 99 && clear(p, obj, base.id)) points.push(p);
      }
      if (points.length) break;
    }
    if (!points.length) {
      for (const sign of [-1, 1]) {
        const p = grid({ x: base.x + sign * (w / 2 + 30), y: bowl.y + 55 });
        if (free(blocks, p) && dist(p, obj) <= 99 && clear(p, obj, base.id)) points.push(p);
      }
    }
  } else if (base.kind === 'plant') {
    // Stand to one side so the spout can reach the pot without obscuring the leaves.
    const pot = { x: clamp(base.x, 30, 870), y: clamp(base.y, 180, 570) };
    for (const sign of [-1, 1]) {
      for (const dy of [0, 18, -18]) {
        const p = grid({ x: base.x + sign * (w / 2 + 61), y: base.y + dy });
        if (free(blocks, p) && clear(p, pot, base.id)) points.push(p);
      }
    }
    if (!points.length) {
      for (const sign of [-1, 1]) {
        const p = grid({ x: base.x + sign * (w / 2 + 30), y: base.y });
        if (free(blocks, p) && clear(p, pot, base.id)) points.push(p);
      }
    }
  } else if (top) points.push(grid(base));
  else
    for (const side of [1, 0, 2, 3]) {
      if (base.kind === 'wardrobe' && side !== (base.r + 1) % 4) continue;
      const v = rotate(1, 0, side);
      const p = grid({
        x: v.x ? base.x + v.x * (w / 2 + 30) : obj.x,
        y: v.y ? base.y + v.y * (h / 2 + 24) : obj.y,
      });
      if (target.parent && dist(p, obj) > 99) continue;
      if (seats && !free(blocks, base, base.id)) continue;
      if (seats && !clear(p, base, base.id)) continue;
      points.push(p);
    }
  function clear(a, b, except) {
    const steps = Math.ceil(dist(a, b) / 4);
    for (let i = 1; i <= steps; i++)
      if (!free(blocks, { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }, except))
        return false;
    return true;
  }
  const key = (p) => p.x + 1000 * p.y;
  const ends = new Set(points.filter((p) => free(blocks, p)).map(key));
  if (!ends.size) return null;
  const first = grid(start);
  const queue = [],
    visited = new Set();
  for (const dx of [0, 10, -10])
    for (const dy of [0, 10, -10]) {
      const p = { x: first.x + dx, y: first.y + dy };
      if (free(blocks, p) && clear(start, p)) {
        queue.push(p);
        visited.add(key(p));
      }
    }
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    if (ends.has(key(p))) {
      const path = [];
      for (let cur = p; cur; cur = cur.prev) path.unshift({ x: cur.x, y: cur.y });
      const line = [{ x: start.x, y: start.y }];
      for (let j = 0; j < path.length; ) {
        let k = path.length - 1;
        while (k > j && !clear(line.at(-1), path[k])) k--;
        line.push(path[k]);
        j = k + 1;
      }
      return { line, land: seats ? { x: base.x, y: base.y } : line.at(-1) };
    }
    for (const [dx, dy] of [
      [10, 0],
      [0, 10],
      [-10, 0],
      [0, -10],
    ]) {
      const next = { x: p.x + dx, y: p.y + dy, prev: p };
      if (!visited.has(key(next)) && free(blocks, next)) {
        visited.add(key(next));
        queue.push(next);
      }
    }
  }
  return null;
}
export function point(life, at) {
  const a = life.task;
  if (!a) return life.pos;
  let prev = a.steps[0];
  for (const end of a.steps.slice(1)) {
    if (at < end.t) {
      const k = clamp((at - prev.t) / (end.t - prev.t), 0, 1);
      return { x: prev.x + (end.x - prev.x) * k, y: prev.y + (end.y - prev.y) * k };
    }
    prev = end;
  }
  return { x: prev.x, y: prev.y };
}
export function newLife(now) {
  return {
    at: now,
    pos: { x: 414, y: 424 },
    hunger: 22,
    tired: 22,
    mood: 84,
    food: 3,
    outfit: 0,
    task: null,
    next: now + 18000,
    history: [],
    lamps: [],
    note: '',
    cycle: 0,
    mealSeed: Math.floor(Math.random() * 2 ** 32),
  };
}
export function stop(life, at) {
  if (life.task?.action === 'sleep' && life.task.done) life.stretch = at;
  life.pos = point(life, at);
  life.task = null;
  life.note = '';
  life.retrySleep = false;
  life.next = at + 18000;
}
export function mealReminder(life, layout) {
  if (life.hunger < 64 || (life.task?.action === 'eat' && !life.task.returning)) return '';
  if (!life.food) return '肚子饿啦，主人帮我添点饭吧！';
  if (!layout.some((f) => f.kind === 'bowl')) return '肚子饿啦，帮我放个饭碗吧！';
  return life.bowlBlocked ? '我够不到饭碗，帮我挪一挪吧！' : '';
}

// Store the random sequence so both clients can predict the same next action between syncs.
function chooseSeat(life) {
  life.mealSeed = (Math.imul(life.mealSeed ?? life.at, 1664525) + 1013904223) >>> 0;
  return life.mealSeed < 0x80000000;
}
export function plan(life, layout, action, at, id = '', choice = 0, meal = {}) {
  const active = life.task;
  if (!meal.returning && !active?.returning && active?.action === action && (!id || active.id === id) && active.choice === choice) return true;
  const targets = layout.filter((f) => (!id || f.id === id) && types[f.kind][3] === action);
  const pos = point(life, at);
  targets.sort((a, b) => dist(pos, world(layout, a)) - dist(pos, world(layout, b)));
  stop(life, at);
  const previous = active?.steps.find((step) => step.t === active.edge);
  const floor = obstacles(layout);
  // Use the reachable side to leave a seat or bed, even when another side is closer.
  const outside =
    previous && at >= active.edge && free(floor, previous) && !free(floor, pos)
      ? { x: previous.x, y: previous.y }
      : nearest(floor, pos);
  if (outside) life.pos = outside;
  if (action === 'stand') return true;
  if (action === 'eat' && !life.food && !meal.returning) {
    life.note = '饭碗空啦，帮我添点饭吧';
    return false;
  }
  for (const f of targets) {
    const handed = action === 'eat' && !!meal.handed;
    let path = handed ? { line: [life.pos], land: life.pos } : route(layout, life.pos, f);
    if (!path) continue;
    let t = at;
    const steps = [{ x: life.pos.x, y: life.pos.y, t }];
    // Match short indoor steps. Carrying the bowl is a little slower.
    function walk(line, msPerUnit) {
      for (const p of line.slice(1)) {
        const distance = dist(steps.at(-1), p);
        if (distance) steps.push({ ...p, t: (t += Math.ceil(distance * msPerUnit)) });
      }
    }
    let seat = '', reach, pickup;
    if (action === 'eat') {
      life.bowlBlocked = false;
      walk(path.line, meal.returning ? 15 : 13);
      reach = t;
      pickup = t += handed ? 750 : 1250;
      steps.push({ x: path.land.x, y: path.land.y, t });
      // Retrace the clear approach if the owner asked her to eat at the starting point.
      let destination = meal.inPlace && !meal.returning
        ? { line: path.line.slice().reverse(), land: life.pos }
        : { line: [path.land], land: path.land };
      if (!meal.returning && (meal.seated ?? chooseSeat(life))) {
        const chairs = layout.filter((item) => item.kind === 'chair')
          .sort((a, b) => dist(a, path.land) - dist(b, path.land));
        for (const chair of chairs) {
          const seated = route(layout, path.land, chair);
          if (!seated) continue;
          seat = chair.id;
          destination = seated;
          break;
        }
      }
      path = destination;
    }
    walk(path.line, action === 'eat' ? 15 : 13);
    if (steps.length === 1) steps.push({ ...life.pos, t: (t += 300) });
    const edge = t;
    if (dist(steps.at(-1), path.land) > 0) steps.push({ ...path.land, t: (t += 700) });
    life.task = {
      id: f.id,
      action,
      choice,
      ...(action === 'eat' ? { seat, reach, pickup, handed, returning: !!meal.returning, inPlace: !!meal.inPlace } : {}),
      steps,
      edge,
      arrive: t,
      done: false,
      until:
        t +
        ({
          sleep: 6 * 3600000,
          sit: 46000,
          play: 20000,
          dress: 3600,
          light: 1600,
          drink: 4200,
          eat: 5600,
          water: 5000,
          read: 46000,
          write: 20000,
        }[action] || 5000),
    };
    return true;
  }
  if (action === 'eat') life.bowlBlocked = targets.length > 0;
  life.retrySleep = action === 'sleep';
  life.note =
    action === 'sleep'
      ? targets.length
        ? '去床的路被挡住啦，帮我挪一下吧'
        : '我的床去哪儿啦？帮我放张床吧'
      : targets.length
        ? '路被挡住啦，帮我挪一挪吧'
        : '还没有合适的家具呢';
  life.next = at + 60000;
  return false;
}
export function replan(life, layout, at) {
  const a = life.task;
  life.bowlBlocked = false;
  life.lamps = life.lamps.filter((id) => get(layout, id)?.kind === 'lamp');
  if (!a) {
    life.pos = nearest(obstacles(layout), life.pos);
    if (life.retrySleep) plan(life, layout, 'sleep', at);
    return;
  }
  const f = get(layout, a.id);
  if (
    a.done &&
    f &&
    types[f.kind][3] === a.action &&
    (a.action === 'sleep' || a.action === 'sit') &&
    dist(f, life.pos) < 0.01
  )
    return;
  stop(life, at);
  plan(life, layout, a.done && a.action !== 'sleep' ? 'stand' : a.action, at, f ? a.id : '', a.choice,
    { seated: !!a.seat, inPlace: a.inPlace, handed: a.handed, returning: a.returning });
}

const hour = 3600000;
const night = (at) => (((Math.floor(at / hour) + 8) % 24) + 24) % 24;
function arrive(life, layout, a) {
  const f = get(layout, a.id);
  const seat = a.seat && get(layout, a.seat);
  if (!f || (a.seat && (!seat || seat.kind !== 'chair' || dist(life.pos, seat) > 0.01)) ||
      (['sleep', 'sit'].includes(a.action) && dist(life.pos, f) > 0.01)) {
    replan(life, layout, a.arrive);
    return;
  }
  if (a.returning) {
    plan(life, layout, 'stand', a.arrive);
    life.next = a.arrive + 18000;
    return;
  }
  a.done = true;
  if (a.action === 'eat') {
    life.food--;
    life.hunger = Math.max(0, life.hunger - 56);
  }
  if (a.action === 'light')
    life.lamps = life.lamps.includes(a.id) ? life.lamps.filter((v) => v !== a.id) : [...life.lamps, a.id];
  if (a.action === 'dress') life.outfit = a.choice;
  if (a.action === 'play') life.mood = Math.min(100, life.mood + 10);
  life.history = [...life.history.slice(-5), { action: a.action, time: a.arrive }];
}
function decide(life, layout, at, custom) {
  const h = night(at);
  const has = (kind) => layout.some((f) => f.kind === kind);
  const sleepy = life.tired >= 82 || ((h >= 23 || h < 7) && life.tired >= 27);
  if (life.hunger >= 64 && life.food && has('bowl') && plan(life, layout, 'eat', at)) return;
  if (!custom && has('wardrobe') && ((sleepy && life.outfit !== 1) || (!sleepy && h >= 7 && life.outfit === 1))) {
    if (plan(life, layout, 'dress', at, '', sleepy ? 1 : 0)) return;
  }
  if (sleepy) {
    if (!plan(life, layout, 'sleep', at)) life.next = at + hour / 4;
    return;
  }
  const choices = layout.filter((f) => !['bowl', 'wardrobe', 'bed'].includes(f.kind));
  const f = (life.mood < 55 && choices.find((i) => i.kind === 'rug')) || choices[life.cycle++ % choices.length];
  if (f) plan(life, layout, types[f.kind][3], at, f.id);
  if (!life.task) life.next = at + hour / 6;
  if (!life.note) life.note = mealReminder(life, layout);
}
export function shift(life, ms) {
  life.at += ms;
  life.next += ms;
  if (life.stretch) life.stretch += ms;
  if (life.reaction) life.reaction.at += ms;
  if (life.task) {
    if (life.task.reach != null) life.task.reach += ms;
    if (life.task.pickup != null) life.task.pickup += ms;
    for (const p of life.task.steps) p.t += ms;
    for (const k of ['edge', 'arrive', 'until']) life.task[k] += ms;
  }
}
// Advance only across decisions and arrivals. Long absences use a bounded catch-up window.
export function advance(life, layout, now, custom = false) {
  if (now - life.at > 72 * hour) shift(life, now - life.at - 72 * hour);
  if (now - life.at > 60000) journeys.set(layout, new Map());
  while (life.at < now) {
    const a = life.task;
    const due = a ? (a.done ? a.until : a.arrive) : life.next;
    const t = Math.max(life.at, Math.min(due, now));
    const hours = (t - life.at) / hour;
    const sleeping = a?.done && a.action === 'sleep';
    life.tired = clamp(life.tired + hours * (sleeping ? -16 : 5), 0, 100);
    life.hunger = clamp(life.hunger + hours * (sleeping ? 3 : 10), 0, 100);
    life.mood = clamp(life.mood - hours * (life.hunger > 80 ? 5 : 1.6), 25, 100);
    life.at = t;
    life.pos = point(life, t);
    if (t < due) break;
    if (!a) decide(life, layout, t, custom);
    else if (!a.done) arrive(life, layout, a);
    else {
      if (a.action === 'eat' && a.reach != null && plan(life, layout, 'eat', t, a.id, 0, { returning: true })) continue;
      plan(life, layout, 'stand', t);
      life.next = t + (life.tired >= 82 || (life.hunger >= 64 && life.food) || a.action === 'dress' ? 8000 : 90000);
      life.note = mealReminder(life, layout);
    }
  }
  journeys.delete(layout);
  return life;
}
