const actions = new Set(['enter', 'poke', 'stand', 'sit', 'sleep', 'rest', 'stroll']);
const poses = new Set(['stand', 'sit', 'sleep', 'walk']);
const places = new Set(['rug', 'window', 'lamp', 'bed']);
const validId = value => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
const turnLifetime = 90_000;
const threeMinutes = 3 * 60_000;

const activities = {
  play: { pose: 'stand', place: 'rug' },
  watch: { pose: 'sit', place: 'window' },
  read: { pose: 'sit', place: 'lamp' },
  nap: { pose: 'sleep', place: 'bed' },
};
const actor = row => ({ id: row.accountId, name: row.actorName || row.displayName, owner: row.role === 'owner' });
const details = row => ({
  action: row.action, pose: row.pose, place: row.place, happenedAt: row.happenedAt,
});

export function nestEvent(body) {
  if (!body || !validId(body.id) || !actions.has(body.action) || !poses.has(body.pose) || !places.has(body.place)) return null;
  if (poses.has(body.action) && body.action !== body.pose) return null;
  if (body.action === 'stroll' && body.pose !== 'walk') return null;
  if (body.action === 'rest' && body.pose !== 'sit' && body.pose !== 'sleep') return null;
  return { eventId: body.id, action: body.action, pose: body.pose, place: body.place };
}

export function nestStorage(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nest_events (
      id INTEGER PRIMARY KEY,
      accountId INTEGER NOT NULL REFERENCES accounts(id),
      eventId TEXT NOT NULL,
      action TEXT NOT NULL,
      pose TEXT NOT NULL,
      place TEXT NOT NULL,
      happenedAt INTEGER NOT NULL,
      responseStatus TEXT NOT NULL DEFAULT 'local',
      reply TEXT NOT NULL DEFAULT '',
      actorName TEXT NOT NULL DEFAULT '',
      UNIQUE (accountId,eventId)
    );
    CREATE INDEX IF NOT EXISTS nest_event_recent ON nest_events (accountId, id DESC);
    CREATE INDEX IF NOT EXISTS nest_event_time ON nest_events (happenedAt);
    CREATE INDEX IF NOT EXISTS nest_response_pending ON nest_events (id, happenedAt)
      WHERE responseStatus = 'pending';
  `);
  if (!db.prepare('PRAGMA table_info(nest_events)').all().some(column => column.name === 'actorName')) {
    db.exec("ALTER TABLE nest_events ADD COLUMN actorName TEXT NOT NULL DEFAULT ''");
  }
  const select = `SELECT e.*, a.displayName, a.role FROM nest_events e JOIN accounts a ON a.id=e.accountId`;
  const read = db.prepare('SELECT * FROM nest_events WHERE accountId=? AND eventId=?');
  const insert = db.prepare(`
    INSERT INTO nest_events (accountId,eventId,action,pose,place,happenedAt,responseStatus,actorName)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (accountId,eventId) DO NOTHING
  `);
  const recentPoke = db.prepare(`SELECT 1 FROM nest_events WHERE accountId=? AND action='poke'
    AND (responseStatus='pending' AND happenedAt>? OR responseStatus='done' AND happenedAt>?) LIMIT 1`);
  const queued = db.prepare(`SELECT count(*) AS count FROM nest_events
    WHERE responseStatus='pending' AND action='poke' AND happenedAt>?`);
  const recentActivity = db.prepare(`SELECT 1 FROM nest_events WHERE happenedAt>? AND action IN ('enter','poke') LIMIT 1`);
  const daily = db.prepare(`SELECT action,pose,place,happenedAt FROM nest_events
    WHERE eventId LIKE 'daily:%' AND responseStatus='done' AND happenedAt>=? ORDER BY id DESC LIMIT 1`);
  const jobs = db.prepare(`${select} WHERE e.responseStatus='pending' AND e.id>? AND e.happenedAt>?
    AND (e.action='poke' OR e.action='idle') AND (? OR e.accountId=? AND e.action='poke') ORDER BY e.id LIMIT 1`);
  const write = db.prepare(`UPDATE nest_events SET action=?, pose=?, place=?, responseStatus=?, reply=?
    WHERE id=? AND responseStatus='pending' AND happenedAt>?`);
  const counts = db.prepare(`SELECT action,count(*) AS count FROM nest_events
    WHERE (? OR accountId=?) AND action!='idle' GROUP BY action`);
  const contextRows = db.prepare(`${select} WHERE (? OR e.accountId=?) AND e.action!='idle'
    ORDER BY e.id DESC LIMIT ?`);
  const filtered = db.prepare(`${select} WHERE (? OR e.accountId=?) AND e.action!='idle'
    AND (e.action=? OR e.pose=? OR e.place=?) ORDER BY e.id DESC LIMIT 6`);
  const day = now => Math.floor((now + 8 * 3600_000) / 86400_000);
  const view = (event, now) => event && {
    id: event.eventId,
    status: event.responseStatus === 'pending' && now - event.happenedAt >= turnLifetime ? 'failed' : event.responseStatus,
    reply: event.reply,
  };

  function context(accountId, filter, visibility = 'self') {
    if (!accountId) return { events: [], totals: {} };
    const all = visibility === 'owner' ? 1 : 0;
    const items = contextRows.all(all, accountId, 12);
    if (actions.has(filter) || poses.has(filter) || places.has(filter) || Object.hasOwn(activities, filter)) {
      const seen = new Set(items.map(event => event.id));
      items.push(...filtered.all(all, accountId, filter, filter, filter).filter(event => !seen.has(event.id)));
    }
    return {
      events: items.map(row => ({
        ...details(row),
        ...(row.eventId.startsWith('daily:') ? {} : { actor: actor(row) }),
        reply: row.accountId === accountId ? row.reply : '',
      })),
      totals: Object.fromEntries(counts.all(all, accountId).map(row => [row.action, row.count])),
    };
  }

  return {
    add(account, event, now = Date.now()) {
      const { eventId, action, pose, place } = event;
      let status = 'local';
      if (action === 'poke') {
        status = recentPoke.get(account.id, now - turnLifetime, now - 4_000) || queued.get(now - turnLifetime).count >= 8
          ? 'busy' : 'pending';
      }
      insert.run(account.id, eventId, action, pose, place, now, status, account.displayName);
      const stored = read.get(account.id, eventId);
      if (stored.action !== action || stored.pose !== pose || stored.place !== place) return null;
      const latest = action === 'enter' ? daily.get(day(now) * 86400_000 - 8 * 3600_000) : null;
      return latest ? { ...view(stored, now), activity: details(latest) } : view(stored, now);
    },
    get(accountId, eventId, now = Date.now()) {
      return validId(eventId) ? view(read.get(accountId, eventId), now) : null;
    },
    context,
    next(ownerId, after, extended, now = Date.now()) {
      if (!ownerId) return null;
      const row = jobs.get(after, now - turnLifetime, Number(extended), ownerId);
      if (!row) return null;
      const info = { id: row.id, ...details(row) };
      if (row.action === 'idle') return info;
      const visitor = actor(row);
      return { ...info, actor: visitor, ...(!visitor.owner && {
        history: context(row.accountId, '').events.slice(0, 8),
      }) };
    },
    schedule(owner, now = Date.now()) {
      if (!owner || recentActivity.get(now - threeMinutes)) return false;
      return insert.run(owner.id, 'daily:' + day(now), 'idle', 'stand', 'rug', now, 'pending', '').changes > 0;
    },
    respond(id, text, activity, now = Date.now()) {
      const event = db.prepare('SELECT action,pose,place FROM nest_events WHERE id=?').get(id);
      if (!event) return false;
      const selection = event.action === 'idle' && Object.hasOwn(activities, activity) ? activities[activity] : null;
      const status = (event.action === 'idle' ? Boolean(selection) : Boolean(text.trim())) ? 'done' : 'failed';
      return write.run(selection ? activity : event.action, selection?.pose ?? event.pose, selection?.place ?? event.place,
        status, event.action === 'poke' ? text : '', id, now - turnLifetime).changes > 0;
    },
  };
}
