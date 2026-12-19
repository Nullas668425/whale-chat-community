import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { labels, mealReminder } from './nest-engine.mjs';
import { replyInstruction } from './community-turns.mjs';
import { cleanText } from './community-behavior.mjs';
import { plainWhaleReply, stickerIntent, stickerPlan, truthfulStickerReply } from './community-replies.mjs';

const specialAddresses = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]])
  specialAddresses.addSubnet(address, prefix);
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]])
  specialAddresses.addSubnet(address, prefix, 'ipv6');
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

function publicAddress(address, family) {
  if (family === 4) return !specialAddresses.check(address);
  return family === 6 && globalIpv6.check(address, 'ipv6') && !specialAddresses.check(address, 'ipv6');
}

function checkCustomHostname(hostname) {
  const host = hostname.replace(/^\[|\]$/gu, '');
  const family = isIP(host);
  if (family ? !publicAddress(host, family) : !host.replace(/\.$/u, '').includes('.'))
    throw new Error('provider_address_not_public');
}

export function modelEndpoint(value, allowBase = false) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('invalid_endpoint');
  const endpoint = new URL(value);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw new Error('invalid_endpoint');
  if (allowBase) {
    const path = endpoint.pathname.replace(/\/+$/u, '');
    endpoint.pathname = path.endsWith('/chat/completions') ? path : `${path || '/v1'}/chat/completions`;
  }
  if (!endpoint.pathname.endsWith('/chat/completions')) throw new Error('invalid_endpoint');
  return endpoint.href;
}

export function validateCustomModelEndpoint(endpoint) {
  checkCustomHostname(new URL(endpoint).hostname);
}

async function resolveOverHttps(host, family, resolver, signal) {
  const url = new URL(resolver);
  const type = family === 4 ? 1 : 28;
  url.searchParams.set('name', host);
  url.searchParams.set('type', family === 4 ? 'A' : 'AAAA');
  const response = await fetch(url, { headers: { Accept: 'application/dns-json' }, redirect: 'error', signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('provider_dns_error');
  }
  const { Answer } = await response.json();
  return (Answer ?? []).filter(record => record.type === type && isIP(record.data) === family)
    .map(record => ({ address: record.data, family }));
}

// Return the filtered addresses to the socket itself so the connection uses the checked result.
async function publicModelAddresses(host, options, resolver, signal) {
  let addresses;
  if (resolver) {
    const families = options.family ? [options.family] : [4, 6];
    const results = await Promise.allSettled(families.map(family => resolveOverHttps(host, family, resolver, signal)));
    addresses = results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  } else addresses = await lookup(host, { ...options, all: true });
  const allowed = addresses.filter(({ address, family }) => publicAddress(address, family));
  if (!allowed.length) throw new Error('provider_address_not_public');
  return allowed;
}

export class ModelProviderError extends Error {
  constructor(status) {
    super('provider_error');
    this.status = status;
  }
}

function requestCustomModel(endpoint, { method, headers, body, signal }, resolver) {
  validateCustomModelEndpoint(endpoint);
  return new Promise((resolve, reject) => {
    const outgoing = request(endpoint, {
      method, headers: body === undefined ? headers : { ...headers, 'Content-Length': Buffer.byteLength(body) },
      signal, agent: false, rejectUnauthorized: true,
      lookup(host, options, callback) {
        publicModelAddresses(host, options, resolver, signal).then(addresses => {
          if (options.all) callback(null, addresses);
          else callback(null, addresses[0].address, addresses[0].family);
        }, callback);
      },
    }, incoming => {
      if (incoming.statusCode >= 200 && incoming.statusCode < 300) resolve(incoming);
      else {
        incoming.destroy();
        reject(new ModelProviderError(incoming.statusCode));
      }
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

async function readProviderJson(endpoint, options, { customEndpoint = false, resolver } = {}, limit = 262_144) {
  let stream;
  if (customEndpoint) stream = await requestCustomModel(endpoint, options, resolver);
  else {
    const response = await fetch(endpoint, { ...options, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ModelProviderError(response.status);
    }
    stream = response.body;
  }
  let length = 0;
  const chunks = [];
  for await (const bytes of stream) {
    length += bytes.byteLength;
    if (length > limit) throw new Error('provider_response_too_large');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const openAiEndpoint = 'https://api.openai.com/v1/chat/completions';
const deepSeekEndpoint = 'https://api.deepseek.com/chat/completions';

export async function completeModel(connection, messages, signal, transport) {
  const effort = connection.reasoningEffort ?? 'default';
  const explicitEffort = effort !== 'default';
  const thinkingBudget = explicitEffort && effort !== 'none';
  const budget = thinkingBudget ? 8192 : 384;
  const tokenLimit = explicitEffort && connection.endpoint === openAiEndpoint
    ? { max_completion_tokens: budget } : { max_tokens: budget };
  const reasoning = explicitEffort ? { reasoning_effort: effort } : {};
  if (connection.endpoint === deepSeekEndpoint) {
    if (explicitEffort) reasoning.thinking = { type: thinkingBudget ? 'enabled' : 'disabled' };
    else if (isOfficialDeepSeek(connection)) reasoning.thinking = { type: 'disabled' };
  }
  const data = await readProviderJson(connection.endpoint, {
    method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(thinkingBudget ? 75_000 : 30_000)]),
    headers: { Authorization: `Bearer ${connection.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: connection.model, messages, ...tokenLimit, ...reasoning,
      ...(transport?.tools?.length ? { tools: transport.tools, tool_choice: 'auto' } : {}),
    }),
  }, transport);
  const message = data.choices?.[0]?.message;
  if (!message) throw new Error('provider_response_invalid');
  return { text: typeof message.content === 'string' ? message.content.trim() : '', toolCalls: message.tool_calls, usage: data.usage };
}

export async function listProviderModels(connection, signal, transport) {
  const endpoint = new URL(modelEndpoint(connection.endpoint));
  endpoint.pathname = endpoint.pathname.replace(/\/chat\/completions$/u, '/models');
  const { data } = await readProviderJson(endpoint, {
    method: 'GET', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: { Authorization: `Bearer ${connection.apiKey}`, Accept: 'application/json' },
  }, transport, 2_097_152);
  if (!Array.isArray(data)) throw new Error('provider_model_list_invalid');
  const models = new Map();
  for (const entry of data) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!id || [...id].length > 150 || /[\p{Cc}\p{Cf}]/u.test(id) || models.has(id)) continue;
    const name = typeof entry.name === 'string' ? entry.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() : '';
    models.set(id, { id, name: [...name].slice(0, 100).join('') });
    if (models.size === 1500) break;
  }
  return [...models.values()];
}

function isOfficialDeepSeek(connection) {
  return connection.endpoint === deepSeekEndpoint
    && ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4-pro'].includes(connection.model);
}

function acceptsStickerImages(connection) {
  return isOfficialDeepSeek(connection) && connection.model !== 'deepseek-v4-pro';
}

function stickerTools(images, saved) {
  const tools = [];
  if (images.size) tools.push({ type: 'function', function: {
    name: 'save_sticker', description: '看到适合当表情的图片就收藏并写一句简短标注。普通照片无需收藏。',
    parameters: { type: 'object', properties: { imageId: { type: 'integer', enum: [...images.keys()] },
      label: { type: 'string', description: '方便日后挑选的简短中文标签' } }, required: ['imageId', 'label'] },
  } });
  if (saved.length) tools.push({ type: 'function', function: {
    name: 'send_sticker', description: '挑一个符合这句话情绪的收藏表情，直接发出，可以单独发图。',
    parameters: { type: 'object', properties: { stickerId: { type: 'integer', enum: saved.map(item => item.id) } },
      required: ['stickerId'] },
  } });
  return tools;
}

function visibleImages(message) {
  return message?.attachments.filter(item => item.kind === 'image' && item.status === 'available') ?? [];
}

export function createModelWorker(store, { endpoints, allowCustomEndpoints, customModelDnsUrl }, complete = completeModel, list = listProviderModels) {
  const community = store.community;
  const behavior = community.behavior;
  const abort = new AbortController();
  const running = new Set();
  let timer;
  let warmupAt = 0;
  function transport(connection) {
    return {
      customEndpoint: !endpoints.has(connection.endpoint), resolver: customModelDnsUrl,
    };
  }
  async function measured(accountId, connection, messages, kind, jobId = null, tools = []) {
    const now = Date.now();
    let result;
    try {
      result = await complete(connection, messages, abort.signal, { ...transport(connection), tools });
      return typeof result === 'string' ? { text: result } : result;
    } finally {
      behavior.recordUsage(accountId, connection, result?.usage, kind, jobId, now);
    }
  }
  function publish(job, conversationType, conversationId, text, image = null) {
    store.addMessage({ conversationType, conversationId, role: 'assistant', text, image,
      clientId: `community-job:${job.id}`, speakerName: job.name, whaleId: job.whaleId, notify: true });
  }

  function runStickerRequest(intent, job, conversationType, conversationId, trigger, history) {
    if (intent === 'save') {
      const cutoff = Date.parse(trigger.createdAt) - 15 * 60_000;
      const source = history.slice().reverse().find(message => message.role === 'user'
        && message.senderAccountId === trigger.senderAccountId && Date.parse(message.createdAt) >= cutoff && visibleImages(message).length);
      const image = visibleImages(source)[0];
      if (!image) { publish(job, conversationType, conversationId, '把图片发过来吧，我收到就能收藏。'); return; }
      const saved = store.saveWhaleSticker(job, conversationType, conversationId, source.id, image.id,
        image.mime === 'image/gif' ? '聊天动图' : '聊天表情');
      publish(job, conversationType, conversationId, saved?.already ? '这张已经在收藏里啦。'
        : saved ? '收好啦。' : '这张没存进去，你再发一次试试？');
      return;
    }
    const stickers = store.listWhaleStickers(job.ownerId, job);
    const choice = stickers.find(item => item.label.length >= 2 && trigger.text.includes(item.label)) ?? stickers[0];
    const image = choice && store.whaleStickerForReply(job, choice.id);
    publish(job, conversationType, conversationId, image ? '' : '这个会话里还没存过表情包，你先发我一张？', image ?? null);
  }

  async function reply(job) {
    let status = 'failed';
    try {
      if (!community.turns.active(job.id)) return;
      if (!community.joinedContext(job)) { status = 'revoked'; return; }
      const connection = community.model(job.ownerId, true);
      if (!connection || (!allowCustomEndpoints && !endpoints.has(connection.endpoint))) return;
      const privateChat = job.groupId === null;
      const privateBubble = privateChat && job.messageId === null;
      const options = behavior.options(job.ownerId, privateChat);
      if (privateBubble && (!options.proactive || !options.proactiveProbability || !options.maxWakesPerMinute)) {
        status = 'silent';
        return;
      }
      const conversationType = privateChat ? 'private' : 'group';
      const conversationId = privateChat ? `account:${job.ownerId}` : String(job.groupId);
      const details = store.listConversation({
        conversationType, conversationId, minimumId: job.since ?? 0, limit: 24,
        through: job.messageId ?? undefined,
      });
      const trigger = details.messages.find(item => item.id === job.messageId);
      const speakingToOwner = behavior.isOwner(privateBubble ? job.ownerId : trigger?.senderAccountId, options.ownerEmail);
      const intent = speakingToOwner && trigger ? stickerIntent(trigger.text) : null;
      if (intent) {
        runStickerRequest(intent, job, conversationType, conversationId, trigger, details.messages);
        status = 'done';
        return;
      }
      const imageCandidates = new Map();
      if (options.autoSaveStickers && trigger?.role === 'user' && trigger.senderAccountId) {
        for (const image of visibleImages(trigger).slice(0, 3)) imageCandidates.set(image.id, image.mime);
      }
      const saved = options.autoSendStickers ? store.listWhaleStickers(job.ownerId, job).slice(0, 20) : [];
      let imagePreview;
      if (imageCandidates.size && acceptsStickerImages(connection)) {
        for (const [id, mime] of imageCandidates) {
          if (!['image/jpeg', 'image/png', 'image/gif'].includes(mime)) continue;
          const image = store.bridgeImage(conversationType, conversationId, trigger.id, id);
          if (image?.data.length <= 2_097_152) {
            imagePreview = { id, url: `data:${image.mime};base64,${Buffer.from(image.data).toString('base64')}` };
            break;
          }
        }
      }
      // Some OpenAI reasoning models reject function tools on Chat Completions. Use the existing text actions there.
      const openAiTools = connection.endpoint === openAiEndpoint && ['default', 'none'].includes(connection.reasoningEffort);
      const tools = isOfficialDeepSeek(connection) || openAiTools ? stickerTools(imageCandidates, saved) : [];
      const hasActions = imageCandidates.size > 0 || saved.length > 0;
      const messages = [{
        role: 'system',
        content: `你是「${job.name}」。你的角色设定：${job.persona}\n`
          + (job.groupId === null ? '这是私聊。' : '这是群聊，只根据这个群的对话接话。')
          + (job.messageId === null ? '' : community.rooms.memory(job.whaleId, Date.now(), privateChat && speakingToOwner))
          + '\n' + replyInstruction(options)
          + (job.firstMessage && job.firstMessage !== job.messageId ? '本轮连续收到多条消息，请合并回应。' : '')
          + (job.interruptedDraft ? '对方在你说完前插话。结合新消息决定继续、澄清或转题。下面是没有发送的草稿，仅供参考，不能当作已经说过的话：'
            + job.interruptedDraft + '\n' : '')
          + '只写实际想发的内容。'
          + '不要写名字前缀、括号动作、身份、JSON 或解释怎么回复；不确定就直说。'
          + '收藏和发图是实际操作。没有执行时不要说已经收藏或发出。\n'
          + (speakingToOwner ? `正在和主人说话。如果需要称呼对方，可以叫「${options.ownerTitle}」。` : '主人称呼只能给服务器认定的主人。')
          + (job.messageId === null ? '这是闲时主动接话机会。有具体想说的话才开口，否则只回复 [SILENT]。' : '')
          + (hasActions ? (tools.length
            ? '\n选择收藏或发图时调用对应工具。图片适合当表情就收藏，有贴切的收藏时可以直接用图接话。'
            : '\n如果要执行表情动作，可在正文后另起一行写 [STICKER_ACTIONS] 和 JSON，字段为 saveId、label、sendId，只写需要的字段。')
            + (imageCandidates.size ? ` 本条可收藏图片编号：${[...imageCandidates.keys()].join('、')}。没有看到画面时按上下文写标签。` : '')
            + (imagePreview ? ` 这次附有图片 ${imagePreview.id}。` : '')
            + (saved.length ? ` 本会话收藏：${saved.map(item => `#${item.id} ${item.label}`).join('；')}。` : '') : ''),
      }, ...details.messages.map(message => {
        const role = message.whaleId === job.whaleId ? 'assistant' : 'user';
        const words = role === 'assistant' ? plainWhaleReply(message.text, job.name) : message.text;
        const speaker = job.groupId !== null && role === 'user' ? `${message.speakerName || '群友'}：` : '';
        const text = speaker + (words.slice(0, 2500) || (message.attachments.length ? '（发送了附件）' : ''));
        const content = role === 'user' && imagePreview && trigger.id === message.id
          ? [{ type: 'text', text: text || '（发送了图片）' },
            { type: 'image_url', image_url: { url: imagePreview.url, detail: 'low' } }] : text;
        return { role, content };
      }).filter(message => message.content.length)];
      const response = await measured(job.ownerId, connection, messages, job.messageId === null ? 'proactive' : 'reply', job.id, tools);
      if (!community.turns.active(job.id)) return;
      if (!community.joinedContext(job)) { status = 'revoked'; return; }
      if (abort.signal.aborted) { status = 'interrupted'; return; }
      const plan = stickerPlan(response ?? {}, job.name);
      const currentOptions = behavior.options(job.ownerId, privateChat);
      if (privateBubble && (!currentOptions.proactive || !currentOptions.proactiveProbability || !currentOptions.maxWakesPerMinute)) {
        status = 'silent';
        return;
      }
      let collected = null;
      if (currentOptions.autoSaveStickers && imageCandidates.has(plan.saveId)) {
        let label;
        try { label = cleanText(plan.label, 120); } catch { label = ''; }
        collected = store.saveWhaleSticker(job, conversationType, conversationId, trigger.id, plan.saveId, label || '聊天表情');
      }
      const image = currentOptions.autoSendStickers && saved.some(item => item.id === plan.sendId)
        ? store.whaleStickerForReply(job, plan.sendId) : null;
      const text = [...truthfulStickerReply(plan.text, Boolean(collected), Boolean(image))].slice(0, 1800).join('')
        || (collected && !collected.already && !image ? '这张我收了。' : '');
      if (!text && !image) { status = job.messageId === null ? 'silent' : 'failed'; return; }
      if (image) {
        publish(job, conversationType, conversationId, text, image);
        status = 'done';
      } else if (community.turns.stage(job, text, currentOptions)) {
        status = 'sending';
      }
    } catch {
      if (abort.signal.aborted) status = 'interrupted';
    } finally {
      if (status !== 'sending' && status !== 'interrupted') community.finish(job.id, status);
    }
  }
  // Pokes never enter the conversation queue. Keep the short-lived reply visible
  // only to the owner, and let sync pick it up without blocking the room on a slow model.
  const reactions = new Map();
  const pendingReactions = new Set();
  function studio(id, actor, group, command) {
    const result = community.rooms.request(id, actor, group, command);
    if (!result.owner || result.paused) return result;
    const { now, life, layout } = result;
    let current = reactions.get(id);
    if (result.poked && command.speak === true && !current?.pending && (!current || now >= current.started + 8000)) {
      const connection = community.model(actor, true);
      if (!connection || (!allowCustomEndpoints && !endpoints.has(connection.endpoint))) {
        return { ...result, feedback: '在「鲸鱼与模型」中连接模型后，摸头时就能听到它说话了' };
      }
      const whale = community.ownWhale(actor);
      const { ownerTitle } = behavior.options(actor, true);
      const activity = life.task?.done ? labels[life.task.action] : life.task ? '走路' : '休息';
      const messages = [{
        role: 'system',
        content: `你是「${whale.name}」。角色设定：${whale.persona}\n`
          + `你在小窝里${activity}。心情${Math.round(life.mood)}，`
          + `精力${Math.round(100 - life.tired)}，饱腹${Math.round(100 - life.hunger)}（满分100）。`
          + (mealReminder(life, layout) && !life.food ? '存粮空了，可以顺口请主人添饭。' : '')
          + `请按照性格和此刻状态，对${ownerTitle}刚刚的动作自然回应一句，尽量在20字以内。只写说出口的话，不写前缀、动作或旁白。`,
      }, { role: 'user', content: '（轻轻戳了戳你的脑袋）' }];
      const reaction = { pending: true, started: now };
      reactions.set(id, reaction);
      current = reaction;
      const operation = measured(actor, connection, messages, 'nest-poke')
        .then((answer) => {
          const line = plainWhaleReply(answer?.text || '', whale.name).split(/\r?\n/u)[0];
          reaction.text = [...line].slice(0, 42).join('');
        })
        .catch(() => { reaction.text = ''; })
        .finally(() => {
          reaction.pending = false;
          reaction.expires = Date.now() + 8000;
          pendingReactions.delete(operation);
          setTimeout(() => {
            if (reactions.get(id) === reaction) reactions.delete(id);
          }, 8500).unref();
        });
      pendingReactions.add(operation);
    }
    if (current?.pending) result.thinking = true;
    else if (current?.expires > now) {
      if (current.text) result.speech = current.text;
      else if (!current.reported) {
        result.feedback = '这次没有收到模型回复，请检查「鲸鱼与模型」设置';
        current.reported = true;
      }
    }
    return result;
  }
  function tick() {
    if (abort.signal.aborted) return;
    community.turns.flush(store);
    if (Date.now() - warmupAt >= 5_000) {
      community.queueWarmup();
      warmupAt = Date.now();
    }
    while (running.size < 4) {
      const job = community.takeJob();
      if (!job) break;
      const operation = reply(job).finally(() => running.delete(operation));
      running.add(operation);
    }
  }
  return {
    studio,
    start() {
      community.resetInterrupted();
      timer = setInterval(tick, 200);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      abort.abort();
      await Promise.allSettled([...running, ...pendingReactions]);
    },
    async test(connection, accountId) {
      const result = await measured(accountId, connection, [{ role: 'user', content: '请简短回复：连接成功。' }], 'test');
      if (!result?.text) throw new Error('provider_reply_empty');
      return result;
    },
    async list(connection) {
      return list(connection, abort.signal, transport(connection));
    },
  };
}
