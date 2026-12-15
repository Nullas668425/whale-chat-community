import { modelEndpoint, ModelProviderError, validateCustomModelEndpoint } from './community-model.mjs';
import { defaultWake } from './community-data.mjs';
import { cleanText, validateBehavior, validateRates } from './community-behavior.mjs';
import { validTheme, nestPackLimit } from './nest-pack.mjs';
import { appImage } from './app-images.mjs';

const reasoningEfforts = new Set(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function boundedText(value, limit) {
  if (typeof value !== 'string' || [...value].length > limit || value.includes('\0')) throw new Error('invalid');
  return value.trim();
}

function numbers(values, limit) {
  if (!Array.isArray(values) || values.length > limit || values.some(id => !Number.isSafeInteger(id) || id < 1))
    throw new Error('invalid');
  return [...new Set(values)];
}

export function messageTargets(body, text) {
  const ids = numbers(body.mentionIds ?? [], 8);
  const fromText = [...text.matchAll(/(?:^|\s)@(\d{1,12})(?!\d)/gu)].map(match => Number(match[1]));
  const textQuote = /^>>(\d{1,12})(?:\s|$)/u.exec(text);
  const quote = body.quoteId ?? (textQuote ? Number(textQuote[1]) : undefined);
  return { ids: [...new Set([...ids, ...fromText])].slice(0, 8), quote: numbers(quote === undefined ? [] : [quote], 1)[0] };
}

function wakeSettings(body) {
  const settings = {};
  for (const field of ['active', 'mention', 'name', 'quote']) {
    const value = body[field] ?? defaultWake[field];
    if (typeof value !== 'boolean') throw new Error('invalid');
    settings[field] = value;
  }
  for (const [field, min, max] of [['sample', 0, 100], ['cooldownSeconds', 15, 86400], ['warmupMinutes', 0, 1440]]) {
    const value = body[field] ?? defaultWake[field];
    if (!Number.isInteger(value) || value < min || value > max || (field === 'warmupMinutes' && value > 0 && value < 5))
      throw new Error('invalid');
    settings[field] = value;
  }
  const list = body.keywords ?? [];
  if (!Array.isArray(list) || list.length > 20) throw new Error('invalid');
  settings.keywords = [...new Set(list.map(word => boundedText(word, 40)).filter(Boolean))];
  settings.speakers = numbers(body.speakers ?? [], 30);
  return settings;
}

function image(value, maximum, measure) {
  if (typeof value !== 'string' || value.length > maximum) throw new Error('invalid');
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(value);
  if (!match || match[2].length % 4 !== 0) throw new Error('invalid');
  const data = Buffer.from(match[2], 'base64');
  if (data.toString('base64') !== match[2] || appImage(data, measure)?.mime !== `image/${match[1]}`) throw new Error('invalid');
  return value;
}

function nestPack(body) {
  if (body?.version === 2) {
    try {
      let pixels = 0;
      const pack = validTheme(body, (value, max) => image(value, max, count => {
        pixels += count;
        if (pixels > 36000000) throw new Error('invalid');
      }));
      if (Buffer.byteLength(JSON.stringify(pack)) > nestPackLimit) throw new Error('invalid');
      return pack;
    } catch { throw new Error('invalid'); }
  }
  if (!body || Buffer.byteLength(JSON.stringify(body)) > 4000000) throw new Error('invalid');
  if (body.version !== 1 || !body.actions || typeof body.actions !== 'object' || Array.isArray(body.actions)
      || !Array.isArray(body.furniture) || body.furniture.length > 12) throw new Error('invalid');
  const actions = {};
  for (const [action, frames] of Object.entries(body.actions)) {
    if (!['stand', 'blink', 'walk', 'sit', 'sleep', 'happy', 'shy', 'sad', 'eat', 'drink', 'read'].includes(action)
        || !Array.isArray(frames) || !frames.length || frames.length > 8) throw new Error('invalid');
    actions[action] = frames.map(frame => {
      if (!frame || !Number.isInteger(frame.ms) || frame.ms < 80 || frame.ms > 5000) throw new Error('invalid');
      return { image: image(frame.image, 380_000), ms: frame.ms };
    });
  }
  if (!actions.stand) throw new Error('invalid');
  return {
    version: 1, name: boundedText(body.name, 48) || '自定义小窝',
    background: image(body.background, 1_400_000), actions,
    furniture: body.furniture.map(item => {
      if (!item || !['x', 'y', 'width'].every(field => Number.isFinite(item[field]) && item[field] >= 0 && item[field] <= 100)
          || item.width < 1) throw new Error('invalid');
      return { x: item.x, y: item.y, width: item.width, image: image(item.image, 380_000) };
    }),
    ...(body.table ? { table: image(body.table, 380_000) } : {}),
  };
}

export function createCommunityApi({ store, worker, endpoints, allowCustomEndpoints, usdToCny, HttpError, readJson, sendJson, membership }) {
  const data = store.community;
  return async function handle(request, response, url, account) {
    const pathname = url.pathname;
    const route = `${request.method} ${pathname}`;
    const send = body => sendJson(response, 200, body);
    const json = limit => readJson(request, limit);
    const groupWhales = /^\/api\/groups\/([1-9]\d*)\/whales(?:\/([1-9]\d*)(\/wake)?)?$/u.exec(pathname);
    const invite = /^\/api\/whales\/invitations\/([1-9]\d*)\/(accept|decline)$/u.exec(pathname);
    const nest = /^\/api\/whales\/([1-9]\d*)\/nest(?:\/(visit|studio))?$/u.exec(pathname);
    const avatar = /^\/api\/whales\/([1-9]\d*)\/avatar$/u.exec(pathname);
    const sticker = /^\/api\/whales\/stickers\/([1-9]\d*)$/u.exec(pathname);
    if (!pathname.startsWith('/api/whales/') && !groupWhales) return false;
    try {
      if (route === 'GET /api/whales/me') {
        send({ whale: data.ownWhale(account.id) ?? null, connection: data.model(account.id), endpoints: [...endpoints],
          allowCustomEndpoints, supportsReasoningEffort: true });
      } else if (['/api/whales/behavior', '/api/whales/behavior/private'].includes(pathname)
          && ['GET', 'PUT'].includes(request.method)) {
        const privateChat = pathname.endsWith('/private');
        if (request.method === 'GET') {
          const { configured: _configured, ...options } = data.behavior.options(account.id, privateChat);
          send({ options });
        } else {
          const body = await json(8192);
          let options;
          try {
            const old = data.behavior.options(account.id, privateChat);
            // Older clients don't know about these preferences.
            for (const key of ['replyStyle', 'mergeMessages', 'talkLevel', 'typingSpeed', 'minBubbles', 'maxBubbles'])
              if (!(key in body)) body[key] = old[key];
            options = validateBehavior(body, privateChat);
          }
          catch { throw new HttpError(400, '气泡数为 1～5，打字速度为每秒 1～20 字，最小值不能超过最大值。请检查邮箱、次数和关键词。'); }
          data.behavior.saveOptions(account.id, options, privateChat);
          send({ ok: true });
        }
      } else if (route === 'GET /api/whales/spending') {
        send(data.behavior.spending(account.id, data.model(account.id), { usdToCny }));
      } else if (route === 'PUT /api/whales/spending/rates') {
        const { model, endpoint, ...body } = await json(2048);
        const current = data.model(account.id);
        if (!current || current.model !== model || current.endpoint !== endpoint) throw new HttpError(409, '当前模型已变更，请重新打开花费界面。');
        data.behavior.saveRates(account.id, current, validateRates(body));
        send(data.behavior.spending(account.id, current, { usdToCny }));
      } else if (route === 'GET /api/whales/stickers') {
        const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : Number.MAX_SAFE_INTEGER;
        if (!Number.isSafeInteger(before) || before < 1) throw new Error('invalid');
        const privateOnly = url.searchParams.get('scope') === 'private';
        const page = store.listWhaleStickers(account.id, null, privateOnly).filter(item => item.id < before).slice(0, 25);
        send({ stickers: page.slice(0, 24), next: page.length > 24 ? page[23].id : null });
      } else if (sticker && ['PUT', 'DELETE'].includes(request.method)) {
        const id = Number(sticker[1]);
        const label = request.method === 'PUT' ? cleanText((await json(2048)).label, 120) : undefined;
        if (!Number.isSafeInteger(id) || !store.manageWhaleSticker(account.id, id, label)) throw new Error('denied');
        send({ ok: true });
      } else if (route === 'PUT /api/whales/me') {
        const body = await json(240_000);
        const name = boundedText(body.name, 24);
        if (!name || /[\r\n\p{Cc}\p{Cf}]/u.test(name)) throw new Error('invalid');
        const persona = boundedText(body.persona ?? '', 3000);
        const avatar = body.avatar === '' ? '' : body.avatar === undefined ? undefined : image(body.avatar, 200_000);
        send({ whale: data.saveWhale(account.id, { name, persona, avatar }) });
      } else if (route === 'PUT /api/whales/model' || route === 'POST /api/whales/model/test'
          || route === 'POST /api/whales/models') {
        const body = await json();
        let endpoint;
        try { endpoint = modelEndpoint(body.endpoint, allowCustomEndpoints); }
        catch { throw new HttpError(400, '请填写有效的 HTTPS 模型接口地址。'); }
        if (!endpoints.has(endpoint)) {
          if (!allowCustomEndpoints) throw new HttpError(403, '请从管理员允许的模型服务中选择。');
          try { validateCustomModelEndpoint(endpoint); }
          catch { throw new HttpError(400, '自定义模型服务需要公网 HTTPS 地址。'); }
        }
        const saved = data.model(account.id);
        let apiKey = body.apiKey === undefined ? '' : boundedText(body.apiKey, 2048);
        if (!apiKey && saved?.endpoint === endpoint) apiKey = data.model(account.id, true).apiKey;
        if (!apiKey || /[\r\n\p{Cc}]/u.test(apiKey)) throw new HttpError(400, '请填写这个服务的 API 密钥。');
        if (route === 'POST /api/whales/models') {
          try { send({ models: await worker.list({ endpoint, apiKey }) }); }
          catch (error) {
            if (error instanceof ModelProviderError) {
              if ([401, 403].includes(error.status)) throw new HttpError(502, '模型服务拒绝了密钥，或此密钥无权列出模型。');
              if ([404, 405, 501].includes(error.status)) throw new HttpError(502, '该服务没有提供可用的模型列表接口。');
              if (error.status === 429) throw new HttpError(502, '模型服务暂时限流，请稍后刷新。');
            }
            throw new HttpError(502, '无法读取模型列表，请检查服务地址和网络。');
          }
          return true;
        }
        const model = boundedText(body.model, 150);
        if (!model) throw new HttpError(400, '请先选择模型。');
        const sameModel = saved?.endpoint === endpoint && saved.model === model;
        const reasoningEffort = body.reasoningEffort === undefined
          ? (sameModel ? saved.reasoningEffort : 'default') : body.reasoningEffort;
        if (!reasoningEfforts.has(reasoningEffort)) throw new HttpError(400, '请选择有效的思考强度。');
        const connection = { endpoint, model, apiKey, reasoningEffort };
        if (request.method === 'POST') {
          try { await worker.test(connection, account.id); }
          catch (error) {
            if (reasoningEffort !== 'default' && error instanceof ModelProviderError && [400, 422].includes(error.status))
              throw new HttpError(502, '模型服务拒绝了请求，请检查所选模型支持的思考强度，或试用「默认」。');
            throw new HttpError(502, '模型连接失败，请检查地址、名称、密钥和额度。');
          }
          send({ ok: true });
        } else {
          data.saveModel(account.id, connection);
          send({ ok: true, connection: { endpoint, model, reasoningEffort } });
        }
      } else if (route === 'DELETE /api/whales/model') {
        data.removeModel(account.id);
        send({ ok: true });
      } else if (route === 'GET /api/whales/invitations') {
        send({ invitations: data.invitations(account.id) });
      } else if (invite && request.method === 'POST') {
        data.respond(Number(invite[1]), account.id, invite[2] === 'accept');
        send({ ok: true });
      } else if (groupWhales) {
        const groupId = Number(groupWhales[1]);
        const group = membership(groupId, account);
        const whaleId = Number(groupWhales[2]);
        if (request.method === 'GET' && !whaleId) {
          send({ whales: data.groupWhales(groupId, account.id), available: group.isOwner ? data.directory(groupId, account.id) : [],
            ownWhale: data.ownWhale(account.id)?.id ?? null, groupOwner: group.isOwner });
        } else if (request.method === 'POST' && whaleId && !groupWhales[3]) {
          send(data.invite(groupId, whaleId, account.id));
        } else if (request.method === 'DELETE' && whaleId && !groupWhales[3]) {
          data.remove(groupId, whaleId, account.id);
          send({ ok: true });
        } else if (request.method === 'PUT' && whaleId && groupWhales[3]) {
          data.setWake(groupId, whaleId, account.id, wakeSettings(await json()));
          send({ ok: true });
        } else throw new HttpError(404, '接口不可用。');
      } else if (route === 'POST /api/whales/me/nest/preview') {
        send({ pack: nestPack(await json(nestPackLimit + 250000)) });
      } else if (route === 'PUT /api/whales/me/nest') {
        const body = await json(nestPackLimit + 250000);
        data.setNest(account.id, body.reset === true ? null : nestPack(body));
        send({ ok: true });
      } else if (avatar && request.method === 'GET') {
        const id = Number(avatar[1]);
        const groupId = Number(url.searchParams.get('group') || 0);
        const value = data.visibleWhale(id, account.id, groupId)?.avatar;
        if (!value) throw new HttpError(404, '找不到这张头像。');
        const separator = value.indexOf(',');
        const body = Buffer.from(value.slice(separator + 1), 'base64');
        response.writeHead(200, { 'Content-Type': value.slice(5, value.indexOf(';')),
          'Content-Length': body.length, 'Cache-Control': 'private, max-age=60' });
        response.end(body);
      } else if (nest) {
        const id = Number(nest[1]);
        const groupId = Number(url.searchParams.get('group') || 0);
        if (request.method === 'GET' && !nest[2]) {
          send(data.nest(id, account.id, groupId));
        } else if (request.method === 'POST' && nest[2] === 'studio') {
          send(worker.studio(id, account.id, groupId, await json(32000)));
        } else if (request.method === 'POST' && nest[2] === 'visit') {
          const event = await json(2048);
          if (!/^[a-f0-9]{32}$/u.test(event.id) || !['enter', 'poke', 'feed'].includes(event.action)) throw new Error('invalid');
          data.visit(id, account.id, groupId, event.id, event.action);
          send({ ok: true, id: event.id, status: 'done' });
        } else throw new HttpError(404, '接口不可用。');
      } else throw new HttpError(404, '接口不可用。');
    } catch (error) {
      if (error.message === 'denied') throw new HttpError(404, '找不到相关记录，或你没有操作权限。');
      if (error.message === 'invalid') throw new HttpError(400, '请检查填写的内容或素材包格式。');
      throw error;
    }
    return true;
  };
}
