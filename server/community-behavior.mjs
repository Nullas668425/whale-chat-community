export const defaultBehavior = Object.freeze({
  replyStyle: 'natural', talkLevel: 1, typingSpeed: 6, minBubbles: 1, maxBubbles: 2, mergeMessages: false,
  diveMinSeconds: 0, diveMaxSeconds: 0, minWakesPerMinute: 0, maxWakesPerMinute: 40,
  proactive: false, quietSeconds: 300, proactiveProbability: 20, replyProbability: 0,
  wakeOnMention: true, wakeOnName: true, wakeOnQuote: true, wakeKeywords: [],
  ownerEmail: '', ownerTitle: '主人', autoSaveStickers: false, autoSendStickers: false,
});

const defaultPrivateBehavior = Object.freeze({ ...defaultBehavior, replyProbability: 100,
  maxWakesPerMinute: 10, maxBubbles: 5, mergeMessages: true,
  wakeOnMention: false, wakeOnName: false, wakeOnQuote: false });

export function validateBehavior(body, privateChat = false) {
  const defaults = privateChat ? defaultPrivateBehavior : defaultBehavior;
  const result = { replyStyle: body.replyStyle ?? defaults.replyStyle };
  if (!['natural', 'lively', 'persona'].includes(result.replyStyle)) throw new Error('invalid');
  for (const [field, minimum, maximum] of [
    ['talkLevel', 0, 2], ['typingSpeed', 1, 20], ['minBubbles', 1, 5], ['maxBubbles', 1, 5],
    ['diveMinSeconds', 0, 86400], ['diveMaxSeconds', 0, 86400],
    ['minWakesPerMinute', 0, 120], ['maxWakesPerMinute', 0, 120],
    ['quietSeconds', 5, 86400], ['proactiveProbability', 0, 100], ['replyProbability', 0, 100],
  ]) {
    const value = body[field] ?? defaults[field];
    if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error('invalid');
    result[field] = value;
  }
  if (privateChat) result.diveMinSeconds = result.diveMaxSeconds = 0;
  if (result.minBubbles > result.maxBubbles || result.diveMinSeconds > result.diveMaxSeconds || result.minWakesPerMinute > result.maxWakesPerMinute)
    throw new Error('invalid');
  for (const field of ['mergeMessages', 'proactive', 'wakeOnMention', 'wakeOnName', 'wakeOnQuote', 'autoSaveStickers', 'autoSendStickers']) {
    const value = body[field] ?? defaults[field];
    if (typeof value !== 'boolean') throw new Error('invalid');
    result[field] = value;
  }
  const words = body.wakeKeywords ?? [];
  if (!Array.isArray(words) || words.length > 30) throw new Error('invalid');
  result.wakeKeywords = [...new Set(words.map(word => cleanText(word, 40)).filter(Boolean))];
  result.ownerEmail = cleanText(body.ownerEmail ?? '', 254).toLowerCase();
  if (result.ownerEmail && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(result.ownerEmail)) throw new Error('invalid');
  result.ownerTitle = cleanText(body.ownerTitle ?? '主人', 24) || '主人';
  return result;
}

export function cleanText(value, maximum) {
  if (typeof value !== 'string' || [...value].length > maximum || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('invalid');
  return value.trim();
}

export function validateRates(body) {
  if (!['USD', 'CNY'].includes(body.currency)) throw new Error('invalid');
  const prices = {};
  for (const field of ['input', 'cached', 'output']) {
    if (!Number.isFinite(body[field]) || body[field] < 0 || body[field] > 100000) throw new Error('invalid');
    prices[field] = body[field];
  }
  return { currency: body.currency, ...prices };
}

// 2026-12-08 CFETS central parity rate. Deployments can supply a newer reference rate.
export const defaultUsdToCny = 6.7062;

function standardRates(endpoint, model) {
  if (endpoint !== 'https://api.deepseek.com/chat/completions') return null;
  // Standard peak rates per million tokens. Discounts and account credits are outside this estimate.
  // https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
  if (['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(model))
    return { currency: 'CNY', input: 2, cached: 0.04, output: 8, source: 'standard' };
  if (model === 'deepseek-v4-pro') return { currency: 'CNY', input: 9, cached: 0.30, output: 27, source: 'standard' };
  return null;
}

const tokenCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000 ? value : null;

export function createWhaleBehavior(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS whale_behavior (
      accountId INTEGER PRIMARY KEY REFERENCES accounts(id), settings TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS whale_dive (
      whaleId INTEGER PRIMARY KEY REFERENCES whales(id), until INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS whale_idle_checks (
      whaleId INTEGER NOT NULL REFERENCES whales(id), scope TEXT NOT NULL, checkedAt INTEGER NOT NULL,
      PRIMARY KEY (whaleId, scope)
    );
    CREATE TABLE IF NOT EXISTS whale_model_rates (
      accountId INTEGER NOT NULL REFERENCES accounts(id), endpoint TEXT NOT NULL, model TEXT NOT NULL, prices TEXT NOT NULL,
      PRIMARY KEY (accountId, endpoint, model)
    );
    CREATE TABLE IF NOT EXISTS whale_model_usage (
      id INTEGER PRIMARY KEY, accountId INTEGER NOT NULL REFERENCES accounts(id), jobId INTEGER UNIQUE,
      endpoint TEXT NOT NULL, model TEXT NOT NULL, createdAt INTEGER NOT NULL, kind TEXT NOT NULL,
      input INTEGER, cached INTEGER, output INTEGER, currency TEXT, estimate REAL
    );
    CREATE INDEX IF NOT EXISTS whale_model_usage_account ON whale_model_usage(accountId, createdAt);
  `);
  transaction(() => {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'whale_private_behavior'").get()) return;
    db.exec(`
      CREATE TABLE whale_private_behavior (
        accountId INTEGER PRIMARY KEY REFERENCES accounts(id), settings TEXT NOT NULL
      );
      CREATE TABLE whale_private_dive (
        whaleId INTEGER PRIMARY KEY REFERENCES whales(id), until INTEGER NOT NULL
      );
      INSERT INTO whale_private_behavior SELECT accountId, json_set(settings,
        '$.replyProbability', 100, '$.minWakesPerMinute', 0,
        '$.wakeOnMention', json('false'), '$.wakeOnName', json('false'), '$.wakeOnQuote', json('false'))
        FROM whale_behavior;
    `);
  });
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const optionsTable = privateChat => privateChat ? 'whale_private_behavior' : 'whale_behavior';
  const diveTable = privateChat => privateChat ? 'whale_private_dive' : 'whale_dive';
  function options(accountId, privateChat = false) {
    const row = one(`SELECT settings FROM ${optionsTable(privateChat)} WHERE accountId = ?`, accountId);
    const email = one('SELECT email FROM accounts WHERE id = ?', accountId)?.email || '';
    const settings = row ? JSON.parse(row.settings) : {};
    const defaults = privateChat ? defaultPrivateBehavior : defaultBehavior;
    if (privateChat) settings.diveMinSeconds = settings.diveMaxSeconds = 0;
    return { ...defaults, ...settings, ownerEmail: settings.ownerEmail || email, configured: Boolean(row) };
  }
  function rates(accountId, connection) {
    if (!connection) return null;
    const { endpoint, model } = connection;
    const stored = one('SELECT prices FROM whale_model_rates WHERE accountId = ? AND endpoint = ? AND model = ?', accountId, endpoint, model);
    return stored ? { ...JSON.parse(stored.prices), source: 'custom' } : standardRates(endpoint, model);
  }
  return {
    options,
    saveOptions(accountId, settings, privateChat = false) {
      transaction(() => {
        run(`INSERT INTO ${optionsTable(privateChat)} VALUES (?, ?) ON CONFLICT(accountId) DO UPDATE SET settings = excluded.settings`,
          accountId, JSON.stringify(settings));
        run(`DELETE FROM ${diveTable(privateChat)} WHERE whaleId IN (SELECT id FROM whales WHERE ownerId = ?)`, accountId);
        if (privateChat) run(`DELETE FROM whale_idle_checks WHERE scope = 'private'
          AND whaleId IN (SELECT id FROM whales WHERE ownerId = ?)`, accountId);
      });
    },
    isOwner(accountId, email) {
      return Boolean(email && accountId && one('SELECT 1 FROM accounts WHERE id = ? AND lower(email) = ?', accountId, email));
    },
    diving(whaleId, now, privateChat = false) {
      if (privateChat) return false;
      return (one(`SELECT until FROM ${diveTable(privateChat)} WHERE whaleId = ?`, whaleId)?.until ?? 0) > now;
    },
    markDive(whaleId, now, { diveMinSeconds, diveMaxSeconds }, privateChat) {
      if (privateChat || !diveMaxSeconds) return;
      const seconds = diveMinSeconds + Math.floor(Math.random() * (diveMaxSeconds - diveMinSeconds + 1));
      run(`INSERT INTO ${diveTable(privateChat)} VALUES (?, ?) ON CONFLICT(whaleId) DO UPDATE SET until = excluded.until`,
        whaleId, now + seconds * 1000);
    },
    idleOpportunity(whaleId, scope, now, quietMs) {
      const last = one('SELECT checkedAt FROM whale_idle_checks WHERE whaleId = ? AND scope = ?', whaleId, scope)?.checkedAt;
      if (last !== undefined && now - last < quietMs) return false;
      run(`INSERT INTO whale_idle_checks VALUES (?, ?, ?) ON CONFLICT(whaleId, scope) DO UPDATE SET checkedAt = excluded.checkedAt`,
        whaleId, scope, now);
      return true;
    },
    saveRates(accountId, { endpoint, model }, prices) {
      run(`INSERT INTO whale_model_rates VALUES (?, ?, ?, ?) ON CONFLICT(accountId, endpoint, model) DO UPDATE SET prices = excluded.prices`,
        accountId, endpoint, model, JSON.stringify(prices));
    },
    recordUsage(accountId, connection, usage, kind, jobId, now = Date.now()) {
      const input = tokenCount(usage?.prompt_tokens);
      const output = tokenCount(usage?.completion_tokens);
      const cached = input === null ? null : Math.min(input, tokenCount(usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens) ?? 0);
      const tariff = rates(accountId, connection);
      const estimate = tariff && input !== null && output !== null
        ? ((input - cached) * tariff.input + cached * tariff.cached + output * tariff.output) / 1_000_000 : null;
      run(`INSERT OR IGNORE INTO whale_model_usage
        (accountId, jobId, endpoint, model, createdAt, kind, input, cached, output, currency, estimate)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, accountId, jobId, connection.endpoint, connection.model,
        now, kind, input, cached, output, estimate === null ? null : tariff.currency, estimate);
    },
    spending(accountId, connection, { usdToCny = defaultUsdToCny, now = Date.now() } = {}) {
      const day = 86_400_000;
      const today = Math.floor((now + 8 * 3_600_000) / day) * day - 8 * 3_600_000;
      const summarize = (since) => {
        const { totalCny, ...usage } = one(`SELECT count(*) AS calls,
          count(*) FILTER (WHERE input IS NULL OR output IS NULL) AS missingUsage,
          count(*) FILTER (WHERE estimate IS NULL AND input IS NOT NULL AND output IS NOT NULL) AS unpriced,
          coalesce(sum(input), 0) AS input, coalesce(sum(cached), 0) AS cached, coalesce(sum(output), 0) AS output,
          sum(CASE currency WHEN 'CNY' THEN estimate WHEN 'USD' THEN estimate * ? END) AS totalCny
          FROM whale_model_usage WHERE accountId = ? AND createdAt >= ?`, usdToCny, accountId, since);
        return { ...usage, costs: totalCny === null ? [] : [{ currency: 'CNY', amount: totalCny }] };
      };
      return { today: summarize(today), week: summarize(today - 6 * day), total: summarize(0), usdToCny,
        currentModel: connection?.model ?? null, currentEndpoint: connection?.endpoint ?? null, rates: rates(accountId, connection),
        byModel: all(`SELECT model, count(*) AS calls, coalesce(sum(input), 0) AS input, coalesce(sum(output), 0) AS output
          FROM whale_model_usage WHERE accountId = ? AND createdAt >= ? GROUP BY endpoint, model ORDER BY calls DESC LIMIT 20`,
        accountId, today - 6 * day) };
    },
  };
}
