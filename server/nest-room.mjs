import {
  advance,
  defaults,
  get,
  labels,
  mealReminder,
  newLife,
  outfits,
  plan,
  replan,
  shift,
  validLayout,
} from './nest-engine.mjs';
import { isDeepStrictEqual as same } from 'node:util';

const lease = 30000;
const validId = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
function check(ok) {
  if (!ok) throw new Error('invalid');
}

// Each editor keeps the version it actually saw. Never trust a client-supplied base.
export function merge(base, current, draft, resolutions = {}) {
  const layout = [],
    conflicts = [];
  for (const id of new Set([...current, ...draft, ...base].map((f) => f.id))) {
    const was = get(base, id),
      saved = get(current, id),
      mine = get(draft, id);
    let next = saved;
    if (!same(mine, was)) {
      if (same(saved, was) || same(saved, mine)) next = mine;
      else {
        const pick = resolutions?.[id];
        if (pick === 'mine') next = mine;
        else if (pick !== 'saved') conflicts.push({ id, saved, mine });
      }
    }
    if (next) layout.push(next);
  }
  return { layout, conflicts };
}
export function createRooms(db, transaction, visible) {
  db.exec(`CREATE TABLE IF NOT EXISTS nest_rooms (
    whaleId INTEGER PRIMARY KEY REFERENCES whales(id), state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS nest_commands (
      whaleId INTEGER NOT NULL, actor INTEGER NOT NULL, id TEXT NOT NULL, stamp INTEGER NOT NULL,
      PRIMARY KEY(whaleId,actor,id));
    CREATE INDEX IF NOT EXISTS nest_by_time ON nest_commands(stamp);`);
  const read = db.prepare('SELECT state FROM nest_rooms WHERE whaleId=?');
  const custom = db.prepare("SELECT nestStyle FROM whales WHERE id=?");
  const write = db.prepare(
    'INSERT INTO nest_rooms VALUES (?,?) ON CONFLICT(whaleId) DO UPDATE SET state=excluded.state',
  );
  const insert = db.prepare('INSERT OR IGNORE INTO nest_commands VALUES (?,?,?,?)');
  const count = db.prepare('SELECT COUNT(*) AS n FROM nest_commands WHERE whaleId=? AND actor=? AND stamp>?');
  const purge = db.prepare('DELETE FROM nest_commands WHERE stamp<?');

  function update(id, now, callback, existing = false) {
    return transaction(() => {
      const row = read.get(id);
      if (!row && existing) return '';
      const room = row
        ? JSON.parse(row.state)
        : { layout: defaults(), revision: 1, life: newLife(now), editors: {} };
      const { life, editors } = room;
      now = Math.max(now, life.at);
      const pausedUntil = Math.max(life.at, ...Object.values(editors).map((e) => e.expires));
      for (const [key, e] of Object.entries(editors)) if (e.expires <= now) delete editors[key];
      if (pausedUntil > life.at) shift(life, Math.min(pausedUntil, now) - life.at);
      const style = JSON.parse(custom.get(id).nestStyle);
      const original = !!style.custom;
      const options = (original ? 1 : outfits.length) + (style.extra || 0);
      const changed = room.styleKey !== style.key;
      if (life.outfit >= options || (changed && (original || room.customRole || life.outfit >= outfits.length))) life.outfit = 0;
      if (life.task?.action === 'dress' && (changed || life.task.choice >= options))
        plan(life, room.layout, 'stand', life.at);
      room.customRole = original;
      room.styleKey = style.key;
      if (!Object.keys(editors).length) advance(life, room.layout, now, original || life.outfit >= outfits.length);
      const result = callback(room, now, original, options);
      write.run(id, JSON.stringify(room));
      return result;
    });
  }

  function request(id, actor, group, cmd, clock = Date.now()) {
    const whale = visible(id, actor, group);
    if (!whale) throw new Error('denied');
    const owner = whale.ownerId === actor;
    check(cmd && validId(cmd.session) && validId(cmd.id));
    return update(id, clock, (room, now, original, options) => {
      const { life, editors } = room;
      const { op, session, action } = cmd;
      const editor = editors[session];
      const paused = () => Object.keys(editors).length > 0;
      const result = (extra = {}) => ({
        type: 'studio',
        id: cmd.id,
        owner,
        now,
        life,
        layout: room.layout,
        revision: room.revision,
        paused: paused(),
        editing: owner && !!editors[session],
        ...extra,
      });
      if (op === 'sync') {
        if (owner && editor && cmd.editing === true) editor.expires = now + lease;
        return result();
      }
      if (['begin', 'save', 'cancel'].includes(op)) {
        if (!owner) throw new Error('denied');
        if (op === 'begin') {
          if (!editor && Object.keys(editors).length >= 5)
            return result({ error: '装修设备过多，请先关闭其他设备的装修模式' });
          editors[session] = { base: editor?.base || room.layout, expires: now + lease };
          return result();
        }
        if (op === 'cancel') {
          delete editors[session];
          return result();
        }
        if (!editor) return result({ error: '装修已暂停，请重新进入装修' });
        editor.expires = now + lease;
        check(validLayout(cmd.layout));
        check(cmd.layout.every((f) => !get(editor.base, f.id) || get(editor.base, f.id).kind === f.kind));
        const { layout, conflicts } = merge(
          editor.base,
          room.layout,
          cmd.layout,
          cmd.revision === room.revision ? cmd.picks : {},
        );
        if (conflicts.length) return result({ conflicts });
        if (!validLayout(layout)) return result({ error: '合并后有物品重叠或缺少桌子，请调整摆放或取消后重试' });
        if (!same(room.layout, layout)) {
          room.layout = layout;
          room.revision++;
          replan(life, layout, now);
        }
        delete editors[session];
        return result();
      }
      check(op === 'act');
      if (paused()) return result({ error: '主人正在装修小窝' });
      if (!owner && !['poke', 'feed', 'fun'].includes(action)) throw new Error('denied');
      if (!owner && life.task?.action === 'sleep') return result({ error: '正在休息，请睡醒后再来吧' });
      if (action === 'feed' && life.hunger < 8) return result({ error: '已经吃饱啦' });
      purge.run(now - 86400000);
      if (!owner && count.get(id, actor, now - 3600000).n >= 6)
        return result({ error: '这小时玩得够多啦，稍后再来吧' });
      if (!insert.run(id, actor, cmd.id, now).changes) return result();
      let feedback = '';
      if (action === 'refill') {
        life.food = 3;
        if (!life.retrySleep) life.note = '';
        if (life.hunger >= 64 && life.task?.action !== 'sleep') plan(life, room.layout, 'eat', now);
        feedback = '饭碗添满啦';
      } else if (action === 'poke' || action === 'fun') {
        life.mood = Math.min(100, life.mood + (action === 'poke' ? 4 : 9));
        if (action === 'fun') feedback = '再玩一会儿吧！';
        life.reaction = { action, at: now };
        if (action === 'poke') return result({ poked: true });
      } else if (action === 'feed') {
        life.hunger = Math.max(0, life.hunger - 35);
        life.mood = Math.min(100, life.mood + 4);
        life.reaction = { action, at: now };
        life.history = [...life.history.slice(-5), { action: 'eat', time: now }];
        if (!life.retrySleep) life.note = '';
        feedback = '谢谢你的点心！';
        if (life.task?.action === 'eat' && !life.task.done) plan(life, room.layout, 'stand', now);
      } else {
        check(typeof action === 'string' && Object.hasOwn(labels, action) && action !== 'walk');
        if (action === 'dress' && options === 1) return result({ error: '当前角色没有配套服装，保留原装' });
        const choice = cmd.choice ?? 0;
        check(Number.isInteger(choice) && choice >= 0 && choice < options && typeof (cmd.target ?? '') === 'string');
        if (cmd.target && !get(room.layout, cmd.target)) return result({ error: '家具已变动，请重新选择' });
        plan(life, room.layout, action, now, cmd.target, choice, { inPlace: true,
          handed: action === 'eat' && cmd.handed === true && !!cmd.target });
      }
      return result({ feedback });
    });
  }
  function memory(id, now = Date.now(), privateChat = false) {
    return update(
      id,
      now,
      ({ life, editors, layout }, at, original) => {
        const recent = life.history
          .filter((h) => at - h.time < 6 * 3600000)
          .slice(-3)
          .map((h) => labels[h.action]);
        const doing = !Object.keys(editors).length && life.task?.done ? labels[life.task.action] : '';
        const parts = [
          doing && '正在' + doing,
          privateChat && mealReminder(life, layout) && (life.food
            ? '饿了但拿不到饭碗，可以请主人检查饭碗的位置' : '肚子饿了，存粮已空，请自然地提醒主人给小窝添饭'),
          recent.length && '近六小时做过' + recent.join('、'),
          !original && outfits[life.outfit] && '穿着' + outfits[life.outfit],
        ].filter(Boolean);
        return parts.length
          ? '\n你自己的小窝生活摘要（仅在相关时提及，不猜测访客或主人行为）' + parts.join('，') + '。'
          : '';
      },
      true,
    );
  }
  return { request, memory };
}
