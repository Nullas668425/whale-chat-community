import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const defaultWake = {
  active: true, mention: true, name: true, quote: true, keywords: [], speakers: [],
  sample: 0, cooldownSeconds: 90, warmupMinutes: 0,
};

export function createCommunityData(db, transaction, key) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS whales (
      id INTEGER PRIMARY KEY, ownerId INTEGER NOT NULL UNIQUE REFERENCES accounts(id),
      name TEXT NOT NULL, persona TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '', nest TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS model_connections (
      accountId INTEGER PRIMARY KEY REFERENCES accounts(id), endpoint TEXT NOT NULL,
      model TEXT NOT NULL, secret TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_whales (
      id INTEGER PRIMARY KEY AUTOINCREMENT, groupId INTEGER NOT NULL REFERENCES chat_groups(id),
      whaleId INTEGER NOT NULL REFERENCES whales(id), since INTEGER NOT NULL,
      wake TEXT NOT NULL, checkedAt INTEGER NOT NULL, lastQueuedAt INTEGER NOT NULL DEFAULT 0,
      UNIQUE(groupId, whaleId)
    );
    CREATE TABLE IF NOT EXISTS whale_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, groupId INTEGER NOT NULL REFERENCES chat_groups(id),
      whaleId INTEGER NOT NULL REFERENCES whales(id), requiredAccountId INTEGER NOT NULL REFERENCES accounts(id),
      requestedBy INTEGER NOT NULL REFERENCES accounts(id), UNIQUE(groupId, whaleId)
    );
    CREATE TABLE IF NOT EXISTS model_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, whaleId INTEGER NOT NULL REFERENCES whales(id),
      groupId INTEGER, membershipId INTEGER, messageId INTEGER REFERENCES messages(id),
      state TEXT NOT NULL DEFAULT 'pending', createdAt INTEGER NOT NULL, finishedAt INTEGER
    );
    CREATE INDEX IF NOT EXISTS model_jobs_queue ON model_jobs(state, id);
    CREATE UNIQUE INDEX IF NOT EXISTS model_jobs_message ON model_jobs(whaleId, messageId)
      WHERE messageId IS NOT NULL;
    CREATE TABLE IF NOT EXISTS whale_visits (
      whaleId INTEGER NOT NULL REFERENCES whales(id), visitorId INTEGER NOT NULL REFERENCES accounts(id),
      id TEXT NOT NULL, action TEXT NOT NULL, createdAt INTEGER NOT NULL,
      PRIMARY KEY(whaleId, visitorId, id)
    );
  `);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const publicWhale = ({ id, name }) => ({ id, name });
  const ownWhale = accountId => one('SELECT id, name, persona FROM whales WHERE ownerId = ?', accountId);
  const group = (groupId, accountId) => one(`SELECT accountId, memberRole FROM group_members
    WHERE groupId = ? AND accountId = ?`, groupId, accountId);
  const groupOwner = groupId => one('SELECT createdBy FROM chat_groups WHERE id = ?', groupId)?.createdBy;
  const member = (groupId, whaleId) => one(`SELECT gw.*, w.ownerId, w.name, w.avatar FROM group_whales gw
    JOIN whales w ON w.id = gw.whaleId WHERE gw.groupId = ? AND gw.whaleId = ?`, groupId, whaleId);
  const whale = id => one('SELECT id, ownerId, name, persona, avatar FROM whales WHERE id = ?', id);
  const highWater = groupId => one(`SELECT coalesce(max(id), 0) AS id FROM messages
    WHERE conversationType = 'group' AND conversationId = ?`, String(groupId)).id;
  function seal(value, connection) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(connection));
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }
  function unseal(value, connection) {
    const bytes = Buffer.from(value, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(connection));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  }
  function visibleWhale(id, accountId, groupId) {
    const target = whale(id);
    if (!target) return null;
    if (target.ownerId === accountId) return target;
    if (groupId && group(groupId, accountId) && member(groupId, id)) return target;
    return null;
  }
  function queue(whaleId, groupId, membershipId, messageId, now) {
    if (!one(`SELECT 1 FROM model_connections c JOIN whales w ON w.ownerId = c.accountId
      WHERE w.id = ?`, whaleId)) return false;
    if (one(`SELECT count(*) AS count FROM model_jobs WHERE whaleId = ?
      AND state IN ('pending','running')`, whaleId).count >= 8) return false;
    if (one('SELECT count(*) AS count FROM model_jobs WHERE whaleId = ? AND createdAt > ?',
      whaleId, now - 3_600_000).count >= 40) return false;
    return Boolean(run(`INSERT OR IGNORE INTO model_jobs (whaleId, groupId, membershipId, messageId, createdAt)
      VALUES (?, ?, ?, ?, ?)`, whaleId, groupId, membershipId, messageId, now).changes);
  }
  function groupCandidates(groupId) {
    return all(`SELECT gw.*, w.name, w.avatar, w.ownerId FROM group_whales gw
      JOIN whales w ON w.id = gw.whaleId WHERE groupId = ? ORDER BY gw.id`, groupId);
  }
  function joinedContext(job) {
    return job.groupId === null || member(job.groupId, job.whaleId)?.id === job.membershipId;
  }
  return {
    ownWhale,
    visibleWhale,
    saveWhale(accountId, { name, persona, avatar }) {
      run(`INSERT INTO whales (ownerId, name, persona, avatar) VALUES (?, ?, ?, ?)
        ON CONFLICT(ownerId) DO UPDATE SET name = excluded.name, persona = excluded.persona,
        avatar = coalesce(?, whales.avatar)`, accountId, name, persona, avatar ?? '', avatar ?? null);
      return ownWhale(accountId);
    },
    model(accountId, includeSecret = false) {
      const row = one('SELECT endpoint, model, secret FROM model_connections WHERE accountId = ?', accountId);
      if (!row) return null;
      return { endpoint: row.endpoint, model: row.model,
        ...(includeSecret ? { apiKey: unseal(row.secret, `${accountId}:${row.endpoint}`) } : {}) };
    },
    saveModel(accountId, { endpoint, model, apiKey }) {
      run(`INSERT INTO model_connections (accountId, endpoint, model, secret) VALUES (?, ?, ?, ?)
        ON CONFLICT(accountId) DO UPDATE SET endpoint = excluded.endpoint, model = excluded.model,
        secret = excluded.secret`, accountId, endpoint, model, seal(apiKey, `${accountId}:${endpoint}`));
    },
    removeModel(accountId) {
      run('DELETE FROM model_connections WHERE accountId = ?', accountId);
    },
    groupWhales(groupId, accountId) {
      return groupCandidates(groupId).map(row => ({
        ...publicWhale({ ...row, id: row.whaleId }),
        owned: row.ownerId === accountId, ...(row.ownerId === accountId ? { wake: JSON.parse(row.wake) } : {}),
      }));
    },
    directory(groupId, accountId) {
      if (groupOwner(groupId) !== accountId) throw new Error('denied');
      return all(`SELECT w.id, w.name, a.displayName AS ownerName FROM whales w
        JOIN accounts a ON a.id = w.ownerId JOIN group_members gm ON gm.accountId = w.ownerId
        WHERE gm.groupId = ? ORDER BY w.id LIMIT 100`, groupId);
    },
    invite(groupId, whaleId, accountId) {
      return transaction(() => {
        const target = whale(whaleId);
        const host = groupOwner(groupId);
        if (!group(groupId, accountId) || !target || !group(groupId, target.ownerId)
            || (host !== accountId && target.ownerId !== accountId)) throw new Error('denied');
        if (member(groupId, whaleId)) return { joined: true };
        if (host === target.ownerId) {
          run(`INSERT INTO group_whales (groupId, whaleId, since, wake, checkedAt) VALUES (?, ?, ?, ?, ?)`,
            groupId, whaleId, highWater(groupId), JSON.stringify(defaultWake), Date.now());
          return { joined: true };
        }
        const required = accountId === host ? target.ownerId : host;
        run(`INSERT OR IGNORE INTO whale_invitations (groupId, whaleId, requiredAccountId, requestedBy)
          VALUES (?, ?, ?, ?)`, groupId, whaleId, required, accountId);
        return { joined: false };
      });
    },
    invitations(accountId) {
      return all(`SELECT i.id, i.groupId, g.name AS groupName, w.name AS whaleName,
        i.requiredAccountId = ? AS canRespond FROM whale_invitations i JOIN chat_groups g ON g.id = i.groupId
        JOIN whales w ON w.id = i.whaleId WHERE i.requiredAccountId = ? OR i.requestedBy = ? ORDER BY i.id`,
      accountId, accountId, accountId);
    },
    respond(id, accountId, accept) {
      return transaction(() => {
        const invite = one(`SELECT i.*, w.ownerId FROM whale_invitations i JOIN whales w ON w.id = i.whaleId
          WHERE i.id = ?`, id);
        if (!invite || (accept ? invite.requiredAccountId !== accountId
          : invite.requiredAccountId !== accountId && invite.requestedBy !== accountId)
          || !group(invite.groupId, accountId) || !group(invite.groupId, invite.ownerId)) throw new Error('denied');
        if (accept) {
          run(`INSERT OR IGNORE INTO group_whales (groupId, whaleId, since, wake, checkedAt)
            VALUES (?, ?, ?, ?, ?)`, invite.groupId, invite.whaleId, highWater(invite.groupId),
          JSON.stringify(defaultWake), Date.now());
        }
        run('DELETE FROM whale_invitations WHERE id = ?', id);
      });
    },
    remove(groupId, whaleId, accountId) {
      transaction(() => {
        if (groupOwner(groupId) !== accountId && whale(whaleId)?.ownerId !== accountId) throw new Error('denied');
        run('DELETE FROM group_whales WHERE groupId = ? AND whaleId = ?', groupId, whaleId);
        run('DELETE FROM whale_invitations WHERE groupId = ? AND whaleId = ?', groupId, whaleId);
      });
    },
    removeOwnerWhales(groupId, accountId) {
      run('DELETE FROM group_whales WHERE groupId = ? AND whaleId IN (SELECT id FROM whales WHERE ownerId = ?)',
        groupId, accountId);
      run('DELETE FROM whale_invitations WHERE groupId = ? AND whaleId IN (SELECT id FROM whales WHERE ownerId = ?)',
        groupId, accountId);
    },
    setWake(groupId, whaleId, accountId, wake) {
      if (member(groupId, whaleId)?.ownerId !== accountId) throw new Error('denied');
      run('UPDATE group_whales SET wake = ?, checkedAt = ? WHERE groupId = ? AND whaleId = ?',
        JSON.stringify(wake), Date.now(), groupId, whaleId);
    },
    setNest(accountId, pack) {
      if (!run('UPDATE whales SET nest = ? WHERE ownerId = ?', JSON.stringify(pack), accountId).changes)
        throw new Error('denied');
    },
    nest(id, accountId, groupId) {
      const target = visibleWhale(id, accountId, groupId);
      if (!target) throw new Error('denied');
      const value = one('SELECT nest FROM whales WHERE id = ?', id).nest;
      return { whale: publicWhale(target), pack: value ? JSON.parse(value) : null };
    },
    visit(id, accountId, groupId, event, action) {
      if (!visibleWhale(id, accountId, groupId)) throw new Error('denied');
      const recent = one('SELECT count(*) AS count FROM whale_visits WHERE whaleId = ? AND visitorId = ? AND createdAt > ?',
        id, accountId, Date.now() - 60_000).count;
      if (recent < 20) run(`INSERT OR IGNORE INTO whale_visits (whaleId, visitorId, id, action, createdAt)
        VALUES (?, ?, ?, ?, ?)`, id, accountId, event, action, Date.now());
    },
    onMessage(message, accountId, groupId, mentionIds, quoteId, now = Date.now()) {
      if (groupId === null) {
        const own = ownWhale(accountId);
        if (own) queue(own.id, null, null, message.id, now);
        return;
      }
      const quote = quoteId && one(`SELECT id, whaleId FROM messages WHERE id = ?
        AND conversationType = 'group' AND conversationId = ?`, quoteId, String(groupId));
      const words = message.text.toLocaleLowerCase('zh-CN');
      for (const row of groupCandidates(groupId)) {
        if (message.id <= row.since) continue;
        const wake = JSON.parse(row.wake);
        const direct = mentionIds.length ? wake.mention && mentionIds.includes(row.whaleId)
          : (wake.name && words.includes(row.name.toLocaleLowerCase('zh-CN')))
          || (wake.quote && quote?.whaleId === row.whaleId && quote.id > row.since)
          || wake.keywords.some(keyword => words.includes(keyword.toLocaleLowerCase('zh-CN')))
          || wake.speakers.includes(accountId);
        const ordinary = wake.active && mentionIds.length === 0
          && now - row.lastQueuedAt >= wake.cooldownSeconds * 1000 && Math.random() * 100 < wake.sample;
        if ((direct || ordinary) && queue(row.whaleId, groupId, row.id, message.id, now))
          run('UPDATE group_whales SET lastQueuedAt = ? WHERE id = ?', now, row.id);
      }
    },
    queueWarmup(now = Date.now()) {
      transaction(() => {
        for (const row of all('SELECT * FROM group_whales WHERE checkedAt < ?', now - 300_000)) {
          const wake = JSON.parse(row.wake);
          if (!wake.active || !wake.warmupMinutes || now - row.checkedAt < wake.warmupMinutes * 60_000) continue;
          run('UPDATE group_whales SET checkedAt = ? WHERE id = ?', now, row.id);
          const last = one(`SELECT createdAt FROM messages WHERE conversationType = 'group'
            AND conversationId = ? AND id > ? ORDER BY id DESC LIMIT 1`, String(row.groupId), row.since);
          if ((!last || now - Date.parse(last.createdAt) >= wake.warmupMinutes * 60_000)
              && queue(row.whaleId, row.groupId, row.id, null, now))
            run('UPDATE group_whales SET lastQueuedAt = ? WHERE id = ?', now, row.id);
        }
      });
    },
    resetInterrupted() {
      run(`UPDATE model_jobs SET state = 'interrupted', finishedAt = ? WHERE state = 'running'`, Date.now());
    },
    takeJob() {
      return transaction(() => {
        const job = one(`SELECT j.*, w.ownerId, w.name, w.persona, gw.since FROM model_jobs j
          JOIN whales w ON w.id = j.whaleId LEFT JOIN group_whales gw ON gw.id = j.membershipId
          WHERE j.state = 'pending' AND NOT EXISTS (SELECT 1 FROM model_jobs busy
            WHERE busy.whaleId = j.whaleId AND busy.state = 'running') ORDER BY j.id LIMIT 1`);
        if (job) run(`UPDATE model_jobs SET state = 'running' WHERE id = ?`, job.id);
        return job;
      });
    },
    joinedContext,
    finish(id, status) {
      run(`UPDATE model_jobs SET state = ?, finishedAt = ? WHERE id = ? AND state = 'running'`,
        status, Date.now(), id);
    },
  };
}
