import { plainWhaleReply, stickerIntent } from './community-replies.mjs';

const cap = 15000;
const stop = /^(?:停|停下|打住|先停一下|别说了|不用说了|先别讲了|不想听了)[。.！!\s]*$/u;
const follow = /^(?:嗯嗯|然后呢|接着讲|继续|你继续|接着说|你接着说|继续说|后来呢|哈哈哈+)[！!。？?~～\s]*$/u;
const unfinished =
  /(?:我跟你说|我和你说|我告诉你|你听我说|还有就是|事情是这样的|(?:遇到|发生)(?:了)?(?:一)?件事|先等等|等一下|[，、：…])[\s。！!]*$/u;

export function replyInstruction({ replyStyle, talkLevel, minBubbles, maxBubbles }) {
  const style = {
    natural: '像熟悉的朋友发消息，跟着对方的情绪和话题自然接话。短问候可以很短，说到兴头上再补充细节。',
    lively: '在角色性格允许的范围内活泼些，喜欢分享感受，合适时顺着话题多说几句。',
    persona: '按角色自己的性格、用词和习惯决定语气、句长和热情程度。',
  }[replyStyle];
  return (
    style +
    ['偏简短，能一句讲清就收住。', '有来有往，留给对方接话的空间。', '可以多分享有意思的细节，主动延展话题。'][
      talkLevel
    ] +
    '把连续发来的消息一起理解。已经说过的话不要重复，不要编造共同经历，不必每次都以提问收尾。' +
    '本轮发' +
    minBubbles +
    '到' +
    maxBubbles +
    '条消息。每条单独占一行，按完整意思自然分段，别凑条数。不要序号、时间戳或分隔标记。'
  );
}

export function bubbles(text, name, { minBubbles, maxBubbles }) {
  const parts = [];
  for (const line of text.split(/\r?\n/u)) {
    const clean = plainWhaleReply(line, name);
    if (clean && !parts.includes(clean)) parts.push(clean);
  }
  while (parts.length < minBubbles) {
    const i = parts.findIndex((part) => /[。！？!?][^。！？!?]/u.test(part));
    if (i < 0) break;
    const pos = parts[i].search(/[。！？!?][^。！？!?]/u) + 1;
    parts.splice(i, 1, parts[i].slice(0, pos), parts[i].slice(pos).trimStart());
  }
  if (parts.length > maxBubbles) parts.push(parts.splice(maxBubbles - 1).join('\n'));
  return parts;
}

function pause(text, speed) {
  const jitter = 0.9 + Math.random() * 0.2;
  return Math.round(Math.min(6500, Math.max(900, (320 + ([...text].length * 1000) / speed) * jitter)));
}

// The job is the unit of generation and usage. A sending job no longer occupies a model slot.
export function createTurns(db, transaction, behavior, joinedContext) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  transaction(() => {
    const columns = all('PRAGMA table_info(model_jobs)').map((c) => c.name);
    for (const [key, type] of Object.entries({
      readyAt: 'INTEGER NOT NULL DEFAULT 0',
      startedAt: 'INTEGER',
      parts: 'TEXT',
      part: 'INTEGER NOT NULL DEFAULT 0',
      speed: 'INTEGER',
      firstMessage: 'INTEGER',
      interruptedDraft: 'TEXT',
    }))
      if (!columns.includes(key)) db.exec('ALTER TABLE model_jobs ADD COLUMN ' + key + ' ' + type);
    db.exec(`CREATE INDEX IF NOT EXISTS jobs_started ON model_jobs(whaleId,startedAt);
      CREATE INDEX IF NOT EXISTS jobs_ready ON model_jobs(state,readyAt);
      CREATE INDEX IF NOT EXISTS jobs_private ON model_jobs(whaleId,groupId,id);`);
  });
  function recent(whaleId, now, ms = 60000) {
    return one(
      `SELECT count(*) AS n FROM model_jobs WHERE whaleId=? AND startedAt>? AND groupId IS NULL`,
      whaleId,
      now - ms,
    ).n;
  }
  function typing(account, now = Date.now()) {
    // A heartbeat contains no text and only affects the current private merge window.
    run(
      `UPDATE model_jobs SET readyAt = min(createdAt+?,max(readyAt,?))
      WHERE whaleId=(SELECT id FROM whales WHERE ownerId=?) AND groupId IS NULL
      AND state='pending' AND firstMessage IS NOT NULL AND createdAt>? AND readyAt>createdAt`,
      cap,
      now + 3200,
      account,
      now - cap,
    );
  }
  function privateInput(whaleId, message, prefs, priority, now) {
    if (!one(`SELECT 1 FROM whales w JOIN model_connections c ON w.ownerId=c.accountId WHERE w.id=?`, whaleId))
      return;
    const text = message.text.trim();
    const current = one(
      `SELECT * FROM model_jobs WHERE whaleId=? AND groupId IS NULL
      AND state IN ('running','sending') ORDER BY id DESC LIMIT 1`,
      whaleId,
    );
    const pending = one(
      `SELECT * FROM model_jobs WHERE whaleId=? AND groupId IS NULL
      AND state='pending' ORDER BY id DESC LIMIT 1`,
      whaleId,
    );
    if ((current || pending) && stop.test(text)) {
      run(
        `UPDATE model_jobs SET state='cancelled',finishedAt=?,parts=NULL,interruptedDraft=NULL
        WHERE whaleId=? AND groupId IS NULL AND state IN ('running','pending','sending')`,
        now,
        whaleId,
      );
      return;
    }
    if (current && !pending && follow.test(text)) return;
    if (!prefs.maxWakesPerMinute) return;
    const merge = prefs.mergeMessages && !stickerIntent(text);
    const join =
      merge &&
      pending?.firstMessage &&
      pending.readyAt > pending.createdAt &&
      (now < pending.createdAt + cap || recent(whaleId, now) >= prefs.maxWakesPerMinute);
    if (
      !join &&
      !current &&
      !priority &&
      recent(whaleId, now) >= prefs.minWakesPerMinute &&
      Math.random() * 100 >= prefs.replyProbability
    )
      return;
    const delay = merge ? (unfinished.test(text) ? 6000 : 2000 + Math.floor(Math.random() * 1001)) : 0;
    if (join) {
      run(
        `UPDATE model_jobs SET messageId=?, readyAt=?,priority=max(priority,?) WHERE id=?`,
        message.id,
        Math.min(pending.createdAt + cap, now + delay),
        Number(priority),
        pending.id,
      );
      return;
    }
    let draft = null;
    if (current && (prefs.mergeMessages || current.messageId === null)) {
      if (current.parts) draft = JSON.stringify(JSON.parse(current.parts).slice(current.part));
      run(
        `UPDATE model_jobs SET state='cancelled',finishedAt=?,parts=NULL,interruptedDraft=NULL WHERE id=?`,
        now,
        current.id,
      );
    }
    // Retire idle prompts which haven't started yet, never let them race a real message.
    run(
      `UPDATE model_jobs SET state='cancelled',finishedAt=? WHERE whaleId=? AND groupId IS NULL
      AND state='pending' AND messageId IS NULL`,
      now,
      whaleId,
    );
    run(
      `INSERT INTO model_jobs(whaleId, messageId, firstMessage, createdAt, readyAt, priority, interruptedDraft)
      VALUES (?,?,?,?,?,?,?)`,
      whaleId,
      message.id,
      message.id,
      now,
      now + delay,
      Number(priority),
      draft,
    );
  }
  function takeJob(now = Date.now()) {
    return transaction(() => {
      // Earlier jobs in the same conversation must finish first. A paused private
      // conversation never blocks a group, or another whale's queue.
      const candidates = all(
        `SELECT j.*, w.ownerId,w.name,w.persona,gw.since FROM model_jobs j
        JOIN whales w ON w.id=j.whaleId LEFT JOIN group_whales gw ON gw.id=j.membershipId
        WHERE j.state='pending' AND j.readyAt<=? AND NOT EXISTS (
          SELECT 1 FROM model_jobs b WHERE b.whaleId=j.whaleId AND b.groupId IS j.groupId
            AND (b.state IN ('running','sending') OR (b.state='pending' AND b.id<j.id))
        ) ORDER BY j.priority DESC,j.id`,
        now,
      );
      for (const job of candidates) {
        if (job.groupId === null) {
          const prefs = behavior.options(job.ownerId, true);
          if (!prefs.maxWakesPerMinute) {
            run(
              "UPDATE model_jobs SET state='disabled',finishedAt=?,interruptedDraft=NULL WHERE id=?",
              now,
              job.id,
            );
            continue;
          }
          if (recent(job.whaleId, now) >= prefs.maxWakesPerMinute) continue;
        }
        run("UPDATE model_jobs SET state='running',startedAt=? WHERE id=?", now, job.id);
        return job;
      }
    });
  }
  function finish(id, status, now = Date.now()) {
    run(
      `UPDATE model_jobs SET state=?,finishedAt=?,parts=NULL,interruptedDraft=NULL WHERE id=?
      AND state IN ('running','sending')`,
      status,
      now,
      id,
    );
  }
  function active(id) {
    return !!one("SELECT 1 FROM model_jobs WHERE id=? AND state='running'", id);
  }
  function stage(job, text, prefs, now = Date.now()) {
    const items = bubbles(text, job.name, prefs);
    if (!items.length) return false;
    return !!run(
      `UPDATE model_jobs SET state='sending',parts=?,speed=?,readyAt=?,interruptedDraft=NULL
      WHERE id=? AND state='running'`,
      JSON.stringify(items),
      prefs.typingSpeed,
      now + pause(items[0], prefs.typingSpeed),
      job.id,
    ).changes;
  }
  function flush(store, now = Date.now()) {
    for (const job of all(
      `SELECT j.*,w.name,w.ownerId FROM model_jobs j JOIN whales w ON w.id=j.whaleId
        WHERE state='sending' AND readyAt<=? ORDER BY readyAt,id LIMIT 64`,
      now,
    )) {
      try {
        if (!joinedContext(job)) {
          finish(job.id, 'revoked', now);
          continue;
        }
        const priv = job.groupId === null;
        if (priv && !job.messageId && !behavior.options(job.ownerId, true).proactive) {
          finish(job.id, 'silent', now);
          continue;
        }
        const items = JSON.parse(job.parts);
        const i = job.part;
        // Commit the cursor with the visible message, including on restart.
        store.addMessage(
          {
            conversationType: priv ? 'private' : 'group',
            conversationId: priv ? 'account:' + job.ownerId : String(job.groupId),
            role: 'assistant',
            text: items[i],
            clientId: 'community-job:' + job.id + ':' + i,
            speakerName: job.name,
            whaleId: job.whaleId,
            notify: i === 0,
          },
          () => {
            if (i + 1 === items.length) finish(job.id, 'done', now);
            else
              run(
                'UPDATE model_jobs SET part=?,readyAt=? WHERE id=?',
                i + 1,
                now + pause(items[i + 1], job.speed),
                job.id,
              );
          },
        );
      } catch {
        finish(job.id, 'failed', now);
      }
    }
  }
  function progress(account, group = null, now = Date.now()) {
    const job =
      group === null
        ? one(
            `SELECT j.state,j.readyAt,j.finishedAt,j.messageId,j.whaleId,w.name FROM model_jobs j
        JOIN whales w ON w.id=j.whaleId WHERE w.ownerId=? AND groupId IS NULL
        ORDER BY j.id DESC LIMIT 1`,
            account,
          )
        : one(
            `SELECT j.state,w.name FROM model_jobs j JOIN group_whales gw ON j.membershipId=gw.id
        JOIN whales w ON w.id=j.whaleId WHERE j.groupId=? AND j.state IN ('sending','running') ORDER BY j.id LIMIT 1`,
            group,
          );
    if (!job) return '';
    if (job.state === 'sending' || job.state === 'running') return job.name + '正在输入…';
    if (job.state === 'pending') {
      if (
        one(
          "SELECT 1 FROM model_jobs WHERE whaleId=? AND groupId IS NULL AND state IN ('running','sending') LIMIT 1",
          job.whaleId,
        )
      )
        return job.name + '正在输入…';
      const limited = recent(job.whaleId, now) >= behavior.options(account, true).maxWakesPerMinute;
      return limited || job.readyAt + 500 < now ? '已排队，稍后回复…' : '等待接话…';
    }
    if (job.messageId && ['failed', 'interrupted'].includes(job.state) && now - job.finishedAt < 60000)
      return '这次回复失败，请重试或检查模型设置';
    return '';
  }
  function resetInterrupted() {
    // Only unreplied jobs need a new model attempt. Sending jobs resume from their durable cursor.
    run(`UPDATE model_jobs SET state='pending',startedAt=NULL WHERE state='running' AND firstMessage IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM whale_model_usage u WHERE u.jobId=model_jobs.id)`);
    run(
      `UPDATE model_jobs SET state='interrupted',finishedAt=?,interruptedDraft=NULL WHERE state='running'`,
      Date.now(),
    );
  }
  return { recent, typing, privateInput, takeJob, finish, active, stage, flush, progress, resetInterrupted };
}
