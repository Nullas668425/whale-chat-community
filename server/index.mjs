import { createHash, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthService, normalizeEmail, validEmail } from './auth.mjs';
import { isAssetId, MediaError, partSize, sendMedia } from './app-media.mjs';
import { decodeAppImage, imageMessageLimit } from './app-images.mjs';
import { decodeAppVoice } from './app-voice.mjs';
import { parseProfile, profileBodyLimit } from './profile.mjs';
import { sendAttachment } from './history-media.mjs';
import { createSmtpMailer, smtpSettings } from './mail.mjs';
import { createPushQueue, pushEndpoint, pushSubscription, vapidSettings } from './push.mjs';
import { createStore } from './storage.mjs';
import { createCommunityApi, messageTargets } from './community-api.mjs';
import { createModelWorker, modelEndpoint } from './community-model.mjs';
import { defaultUsdToCny } from './community-behavior.mjs';

const maxBody = 64 * 1024;
const sessionAge = 90 * 24 * 60 * 60;
const publicDirectory = fileURLToPath(new URL('../public/', import.meta.url));
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.manifest': 'application/manifest+json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function matches(value, expected) {
  return typeof value === 'string'
    && timingSafeEqual(Buffer.from(digest(value), 'hex'), Buffer.from(expected, 'hex'));
}

function secret(value, name) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/u.test(value)) {
    throw new Error(`${name} 需要使用至少 32 个字符的随机密钥。`);
  }
  return value;
}

function portNumber(value, name) {
  const port = Number(value);
  if (!/^\d{1,5}$/u.test(String(value)) || port < 1 || port > 65535) {
    throw new Error(`${name} 需要使用 1 到 65535 的端口号。`);
  }
  return port;
}

function validOrigin(value, defaultOrigin) {
  let url;
  try {
    url = new URL(value || defaultOrigin);
  } catch {
    throw new Error('WHALE_PUBLIC_ORIGIN 需要填写完整的 HTTPS 地址。');
  }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('WHALE_PUBLIC_ORIGIN 需要填写 HTTPS 源地址。HTTP 仅允许本机测试。');
  }
  return url.origin;
}

function directTls(origin, certFile, keyFile) {
  if (!certFile) return null;
  const cert = readFileSync(certFile);
  const key = readFileSync(keyFile);
  const leaf = new X509Certificate(cert);
  const hostname = new URL(origin).hostname.replace(/^\[|\]$/gu, '');
  if (!(isIP(hostname) ? leaf.checkIP(hostname) : leaf.checkHost(hostname, { subject: 'never' }))) {
    throw new Error('HTTPS 证书需要包含 WHALE_PUBLIC_ORIGIN 的服务器地址。');
  }
  if (Date.now() < leaf.validFromDate.getTime() || Date.now() >= leaf.validToDate.getTime()) {
    throw new Error('HTTPS 证书不在有效期内。');
  }
  return { cert, key, minVersion: 'TLSv1.2' };
}

export function loadConfig(env = process.env) {
  const publicPort = portNumber(env.WHALE_PUBLIC_PORT || '3210', 'WHALE_PUBLIC_PORT');
  const publicBind = env.WHALE_PUBLIC_BIND || '127.0.0.1';
  const ipVersion = isIP(publicBind);
  const normalizedBind = ipVersion === 6 && !publicBind.includes('%')
    ? new URL(`http://[${publicBind}]`).hostname
    : publicBind;
  if (!ipVersion || publicBind.includes('%')) throw new Error('WHALE_PUBLIC_BIND 需要填写 IP 地址。');
  const origin = validOrigin(env.WHALE_PUBLIC_ORIGIN, `http://127.0.0.1:${publicPort}`);
  const certFile = env.WHALE_TLS_CERT_FILE;
  const keyFile = env.WHALE_TLS_KEY_FILE;
  if (Boolean(certFile) !== Boolean(keyFile) || (certFile && !origin.startsWith('https:'))) {
    throw new Error('直接启用 HTTPS 时，请同时配置 HTTPS 源地址、证书和对应私钥。');
  }
  if (normalizedBind !== '127.0.0.1' && normalizedBind !== '[::1]' && !certFile
      && !(env.WHALE_BEHIND_TLS_PROXY === 'true' && origin.startsWith('https:'))) {
    throw new Error('直接绑定外部网络地址时需要 HTTPS 证书和私钥。');
  }
  const dataDirectory = path.resolve(env.WHALE_DATA_DIR || './data');
  const bootstrapToken = secret(env.WHALE_LOGIN_TOKEN, 'WHALE_LOGIN_TOKEN');
  const modelKey = Buffer.from(env.WHALE_MODEL_KEY || '', 'hex');
  if (!/^[a-f0-9]{64}$/iu.test(env.WHALE_MODEL_KEY || '') || modelKey.length !== 32)
    throw new Error('WHALE_MODEL_KEY 需要使用 32 字节随机密钥的十六进制形式。');
  const endpoints = new Set((env.WHALE_MODEL_ENDPOINTS || 'https://api.openai.com/v1/chat/completions,https://api.deepseek.com/chat/completions')
    .split(',').map(value => modelEndpoint(value.trim())));
  const customModelDnsUrl = env.WHALE_CUSTOM_MODEL_DNS_URL ? new URL(env.WHALE_CUSTOM_MODEL_DNS_URL) : undefined;
  if (customModelDnsUrl && (customModelDnsUrl.protocol !== 'https:' || customModelDnsUrl.username || customModelDnsUrl.password
      || customModelDnsUrl.search || customModelDnsUrl.hash)) throw new Error('WHALE_CUSTOM_MODEL_DNS_URL 需要填写 HTTPS DNS JSON 接口地址。');
  const usdToCny = Number(env.WHALE_USD_TO_CNY?.trim() || defaultUsdToCny);
  if (!Number.isFinite(usdToCny) || usdToCny <= 0) throw new Error('WHALE_USD_TO_CNY 需要填写正数。');
  return {
    publicPort,
    publicBind,
    origin,
    bootstrapToken,
    modelKey, endpoints, allowCustomEndpoints: env.WHALE_ALLOW_CUSTOM_MODEL_ENDPOINTS === 'true', customModelDnsUrl, usdToCny,
    database: path.join(dataDirectory, 'whale-chat.sqlite'),
    tls: directTls(origin, certFile, keyFile),
    vapid: vapidSettings(env.WHALE_VAPID_PUBLIC_KEY, env.WHALE_VAPID_PRIVATE_KEY, env.WHALE_VAPID_SUBJECT),
    smtp: smtpSettings(env),
  };
}

function sendJson(response, status, body, headers) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function guard(handler, logger) {
  return async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      if (!request.url.startsWith('/') || request.url.startsWith('//')) throw new HttpError(404, '找不到这个页面。');
      await handler(request, response, new URL(request.url, 'http://whale.chat'));
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(error); return; }
      if (error instanceof HttpError || error instanceof MediaError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      logger.error('鲸鲸聊天服务处理请求失败。', error.code || error.name);
      sendJson(response, 500, { error: '聊天服务暂时不可用。' });
    }
  };
}

function readJson(request, bodyLimit = maxBody) {
  if (!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] || '')) {
    throw new HttpError(415, '请发送 JSON 格式的请求。');
  }
  if (Number(request.headers['content-length']) > bodyLimit) {
    throw new HttpError(413, '请求内容太长。');
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size <= bodyLimit) {
        chunks.push(chunk);
      } else {
        chunks.length = 0;
        reject(new HttpError(413, '请求内容太长。'));
      }
    });
    request.on('end', () => {
      if (size > bodyLimit) {
        reject(new HttpError(413, '请求内容太长。'));
        return;
      }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('JSON object required');
        resolve(body);
      } catch {
        reject(new HttpError(400, '请求内容格式有误。'));
      }
    });
    request.on('error', reject);
  });
}

async function readChunk(request) {
  if (request.headers['content-type'] !== 'application/octet-stream') throw new HttpError(415, '需要二进制上传分块。');
  const length = Number(request.headers['content-length']);
  if (!Number.isSafeInteger(length) || length < 1 || length > partSize) throw new HttpError(413, '上传分块过大。');
  const chunks = [];
  let read = 0;
  for await (const chunk of request) {
    read += chunk.length;
    if (read > length) throw new HttpError(413, '上传分块过大。');
    chunks.push(chunk);
  }
  if (read !== length) throw new HttpError(400, '上传分块不完整。');
  return Buffer.concat(chunks, read);
}

function cookieValue(header, name) {
  const cookie = String(header || '').split(';').map((entry) => entry.trim()).find((entry) => entry.startsWith(`${name}=`));
  const value = cookie?.slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/u.test(value || '') ? value : null;
}

function integerParameter(parameters, name, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback } = {}) {
  const value = parameters.get(name);
  if (value === null) return fallback;
  const number = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new HttpError(400, '分页参数有误。');
  }
  return number;
}

function messageBody({ clientId, text, media }, role, hasMedia) {
  const maxLength = role === 'user' ? 4000 : 12000;
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(clientId)) {
    throw new HttpError(400, '消息编号有误。');
  }
  if (typeof text !== 'string' || (!text.trim() && !hasMedia) || [...text].length > maxLength) {
    throw new HttpError(400, `请输入 1 到 ${maxLength} 个字符。`);
  }
  return { clientId, text: Array.isArray(media) ? text : text.trim() };
}


function rateLimiter(limit, windowMs) {
  const windows = new Map();
  return (key) => {
    const now = Date.now();
    if (windows.size >= 128) {
      for (const [id, window] of windows) if (window.until <= now) windows.delete(id);
    }
    const current = windows.get(key);
    if (current && current.until > now) {
      if (current.count >= limit) throw new HttpError(429, '请求过于频繁，请稍后再试。');
      current.count += 1;
      return;
    }
    if (windows.size >= 2048) throw new HttpError(429, '请求过于频繁，请稍后再试。');
    windows.set(key, { count: 1, until: now + windowMs });
  };
}

function remoteKey(request) {
  const forwarded = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (forwarded || request.socket.remoteAddress || 'unknown').slice(0, 128);
}

function authError(error) {
  switch (error?.message) {
    case 'owner_token_invalid': return new HttpError(403, '主人初始化密钥不正确。');
    case 'invalid_registration':
    case 'invalid_code':
    case 'invalid_reset': return new HttpError(400, '请检查邮箱、密码、昵称或验证码格式。');
    case 'email_exists': return new HttpError(409, '这个邮箱已经注册，可以直接登录。');
    case 'incorrect': return new HttpError(400, '验证码不正确。');
    case 'expired':
    case 'missing': return new HttpError(400, '验证码已失效，请重新获取。');
    case 'attempts': return new HttpError(429, '验证码错误次数过多，请重新获取。');
    case 'code_rate_limited': return new HttpError(429, '请稍后再获取验证码。');
    case 'owner_exists': return new HttpError(409, '主人账号已经初始化。');
    case 'owner_required': return new HttpError(409, '请先初始化主人账号。');
    case 'smtp_not_configured': return new HttpError(503, '邮件验证码服务尚未配置，请联系主人。');
    default:
      if (/ENOTFOUND|ECONNECTION|EAUTH|ETIMEDOUT|EENVELOPE/iu.test(String(error?.code || error?.name || ''))) {
        return new HttpError(503, '验证码邮件暂时无法发送，请稍后再试。');
      }
      throw error;
  }
}

async function staticResponse(request, response, pathname, directory) {
  const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  const extension = path.extname(relative).toLowerCase();
  if (!mimeTypes[extension] || !/^[A-Za-z0-9_-][A-Za-z0-9._/-]*$/u.test(relative)
      || relative.split('/').some(segment => !segment || segment.startsWith('.'))) {
    throw new HttpError(404, '找不到这个页面。');
  }
  let body;
  try {
    body = await readFile(path.join(directory, relative));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR') {
      throw new HttpError(404, '找不到这个页面。');
    }
    throw error;
  }
  response.writeHead(200, {
    'Content-Type': mimeTypes[extension],
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:",
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

export function createChatServer(config, { logger = console, pushSend, mailer, completeModel, listModels } = {}) {
  if (config.database !== ':memory:') {
    mkdirSync(path.dirname(config.database), { recursive: true, mode: 0o700 });
  }
  const store = createStore(config.database, config.modelKey);
  const worker = createModelWorker(store, config, completeModel, listModels);
  const bootstrapHash = digest(config.bootstrapToken);
  const push = createPushQueue({ store, vapid: config.vapid, send: pushSend, logger });
  const sendMail = mailer || createSmtpMailer(config.smtp, logger);
  const auth = createAuthService({ store, sendMail, logger });
  const secure = config.origin.startsWith('https:');
  const cookieName = secure ? 'whale_chat_secure' : 'whale_chat';
  const authLimit = rateLimiter(12, 60_000);
  const apiLimit = rateLimiter(180, 60_000);
  const mediaLimit = rateLimiter(400, 60_000);
  const uploadLimit = rateLimiter(280, 60_000);
  const writeLimit = rateLimiter(45, 60_000);
  // Room refreshes and edit heartbeats share a separate budget across devices.
  const typingLimit = rateLimiter(180, 60_000);
  const timelineLimit = rateLimiter(420, 60_000);
  const studioLimit = rateLimiter(150, 60_000);

  function cookie(value, maxAge) {
    return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }

  function session(request) {
    const value = cookieValue(request.headers.cookie, cookieName);
    if (!value) return null;
    const sessionDigest = digest(value);
    const account = store.sessionAccount(sessionDigest);
    return account ? { digest: sessionDigest, account } : null;
  }

  function issueSession(response, account) {
    const value = randomBytes(32).toString('base64url');
    store.addSession(digest(value), account.id, Date.now() + sessionAge * 1000);
    sendJson(response, 200, { ok: true, account }, { 'Set-Cookie': cookie(value, sessionAge) });
  }

  function profileSummary({ id, displayName, avatarUrl }) {
    return { id, displayName, avatarUrl };
  }

  function membership(groupId, account) {
    const group = store.groupForAccount(groupId, account.id);
    if (!group) throw new HttpError(404, '找不到这个群聊，或你还没有加入。');
    return group;
  }

  const handleCommunity = createCommunityApi({
    store, worker, endpoints: config.endpoints, allowCustomEndpoints: config.allowCustomEndpoints,
    usdToCny: config.usdToCny, HttpError, readJson, sendJson, membership,
  });

  function outgoingImage(body, account) {
    if (!Object.hasOwn(body, 'image') && !Object.hasOwn(body, 'stickerId')) return null;
    if (Object.hasOwn(body, 'image') && Object.hasOwn(body, 'stickerId')) {
      throw new HttpError(400, '每条消息请选择一张图片或一个表情。');
    }
    if (Object.hasOwn(body, 'image')) {
      const image = decodeAppImage(body.image);
      if (!image) throw new HttpError(400, '请选择 10 MB 内的 JPG、PNG 或 GIF 图片。');
      return image;
    }
    if (!Number.isSafeInteger(body.stickerId) || body.stickerId < 1) throw new HttpError(400, '表情编号无效。');
    const image = visibleAttachment(() => store.userSticker(account.id, body.stickerId));
    if (!image) throw new HttpError(404, '这个收藏表情已不可用。');
    return image;
  }

  function outgoingMedia(body, account) {
    if (Object.hasOwn(body, 'audio')) {
      if (['media', 'image', 'stickerId'].some(field => Object.hasOwn(body, field))
          || typeof body.text !== 'string' || body.text.trim()) {
        throw new HttpError(400, '请单独发送语音。');
      }
      const audio = decodeAppVoice(body.audio);
      if (!audio) throw new HttpError(400, '请录制 0.5 到 60 秒的语音。');
      return [audio];
    }
    if (!Object.hasOwn(body, 'media')) {
      const image = outgoingImage(body, account);
      return image ? [image] : [];
    }
    if (!Array.isArray(body.media) || body.media.length > 8 || typeof body.text !== 'string'
        || Object.hasOwn(body, 'image') || Object.hasOwn(body, 'stickerId')) {
      throw new HttpError(400, '每条消息最多包含 8 个图片或视频。');
    }
    let offset = 0;
    let videos = 0;
    return body.media.map(item => {
      if (!item || !Number.isSafeInteger(item.offset) || item.offset < offset || item.offset > body.text.length
          || /[\uD800-\uDBFF]/u.test(body.text[item.offset - 1] ?? '') && /[\uDC00-\uDFFF]/u.test(body.text[item.offset] ?? '')) {
        throw new HttpError(400, '图片或视频的位置不正确。');
      }
      offset = item.offset;
      let asset;
      if (isAssetId(item.assetId) && !Object.hasOwn(item, 'stickerId')) {
        asset = store.media.ownedAsset(account.id, item.assetId);
      } else if (Number.isSafeInteger(item.stickerId) && item.stickerId > 0 && !Object.hasOwn(item, 'assetId')) {
        asset = visibleAttachment(() => store.userSticker(account.id, item.stickerId));
      }
      if (!asset) throw new HttpError(404, '图片、视频或表情尚未上传成功。');
      if (asset.kind === 'video' && ++videos > 1) throw new HttpError(400, '每条消息最多发送一段视频。');
      return { ...asset, offset };
    });
  }

  function deliverAttachment(request, response, attachment) {
    if (attachment.assetId) {
      const media = store.media.asset(attachment.assetId);
      if (!media) throw new HttpError(404, '找不到这份附件。');
      return sendMedia(request, response, media, store.media);
    }
    sendAttachment(request, response, attachment);
  }

  function visibleAttachment(read) {
    try {
      return read();
    } catch (error) {
      if (store.isAccessDenied(error)) throw new HttpError(403, '你没有读取这张图片的权限。');
      throw error;
    }
  }

  function addPrivateMessage(role, body, account) {
    const mediaParts = outgoingMedia(body, account);
    const { clientId, text } = messageBody(body, role, mediaParts.length > 0);
    try {
      const message = store.addMessage({
        conversationType: 'private',
        conversationId: `account:${account.id}`,
        role,
        clientId,
        displayClientId: clientId,
        text,
        senderAccountId: account.id,
        speakerName: account.displayName,
        mediaParts,
      }, inserted => store.community.onMessage(inserted, account.id, null, [], null));
      return message;
    } catch (error) {
      if (store.isConflict(error)) throw new HttpError(409, '这个消息编号已经用于另一条消息。');
      throw error;
    }
  }

  function addGroupMessage(groupId, role, account, body) {
    const mediaParts = outgoingMedia(body, account);
    const { clientId, text } = messageBody(body, role, mediaParts.length > 0);
    let targets;
    try { targets = messageTargets(body, text); } catch { throw new HttpError(400, '@ 或引用的消息编号无效。'); }
    try {
      const message = store.addMessage({
        conversationType: 'group',
        conversationId: String(groupId),
        role,
        clientId: role === 'user' ? `${account?.id ?? 'bridge'}:${clientId}` : clientId,
        displayClientId: clientId,
        text,
        mediaParts,
        senderAccountId: role === 'user' ? account?.id ?? null : null,
        speakerName: role === 'user' ? account?.displayName ?? '群友' : '鲸鲸',
        notify: role === 'assistant',
      }, inserted => store.community.onMessage(inserted, account.id, groupId, targets.ids, targets.quote));
      return message;
    } catch (error) {
      if (store.isConflict(error)) throw new HttpError(409, '这个消息编号已经用于另一条消息。');
      throw error;
    }
  }

  async function publicHandler(request, response, url) {
    const read = request.method === 'GET' || request.method === 'HEAD';
    const route = `${request.method} ${url.pathname}`;
    if (/^\/(?:internal)(?:\/|$)/u.test(url.pathname) && !url.pathname.startsWith('/api/')) {
      throw new HttpError(404, '找不到这个页面。');
    }
    if (!url.pathname.startsWith('/api/')) {
      if (!read) throw new HttpError(404, '找不到这个页面。');
      await staticResponse(request, response, url.pathname, config.publicDirectory || publicDirectory);
      return;
    }
    if (!read && request.headers.origin !== config.origin) {
      throw new HttpError(403, '请求来源与聊天地址不匹配。');
    }

    if (route === 'GET /api/status') {
      const owner = store.owner();
      sendJson(response, 200, {
        ownerConfigured: Boolean(owner),
        bootstrapRequired: !owner,
        registrationOpen: true,
        emailVerificationRequired: false,
        emailDeliveryConfigured: Boolean(config.smtp || mailer),
      });
      return;
    }
    if (route === 'POST /api/auth/register') {
      authLimit(remoteKey(request));
      const body = await readJson(request);
      try {
        const account = await auth.register(
          body,
          token => matches(token, bootstrapHash),
        );
        issueSession(response, account);
      } catch (error) {
        throw authError(error);
      }
      return;
    }
    if (route === 'POST /api/auth/register/request') {
      authLimit(remoteKey(request));
      const body = await readJson(request);
      try {
        await auth.requestRegistration(
          body,
          token => matches(token, bootstrapHash),
        );
        sendJson(response, 200, { ok: true, verificationRequired: true });
      } catch (error) {
        throw authError(error);
      }
      return;
    }
    if (route === 'POST /api/auth/register/verify') {
      authLimit(remoteKey(request));
      const { email, code } = await readJson(request);
      try {
        const account = await auth.verifyRegistration(email, code);
        issueSession(response, account);
      } catch (error) {
        throw authError(error);
      }
      return;
    }
    if (route === 'POST /api/auth/login') {
      authLimit(remoteKey(request));
      const { email, password } = await readJson(request);
      const account = await auth.login(email, password);
      if (!account) throw new HttpError(401, '邮箱或密码不正确。');
      issueSession(response, account);
      return;
    }
    if (route === 'POST /api/auth/reset/request') {
      authLimit(remoteKey(request));
      const { email } = await readJson(request);
      try {
        await auth.requestReset(email);
        sendJson(response, 200, { ok: true });
      } catch (error) {
        throw authError(error);
      }
      return;
    }
    if (route === 'POST /api/auth/reset/verify') {
      authLimit(remoteKey(request));
      const { email, code, password } = await readJson(request);
      try {
        await auth.verifyReset(email, code, password);
        sendJson(response, 200, { ok: true });
      } catch (error) {
        throw authError(error);
      }
      return;
    }

    const current = session(request);
    if (route === 'POST /api/logout') {
      if (current) store.removeSession(current.digest);
      sendJson(response, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
      return;
    }
    if (!current) throw new HttpError(401, '请先登录。');
    const account = current.account;

    if (route === 'GET /api/me') {
      sendJson(response, 200, { account });
      return;
    }
    const uploadMatch = /^\/api\/attachments\/uploads\/([a-f0-9-]+)(\/finish)?$/u.exec(url.pathname);
    if (route === 'POST /api/attachments/uploads' || uploadMatch && isAssetId(uploadMatch[1])) {
      uploadLimit(String(account.id));
      if (route === 'POST /api/attachments/uploads') {
        const { kind, size } = await readJson(request);
        sendJson(response, 200, store.media.newUpload(account.id, kind, size));
      } else if (uploadMatch[2] && request.method === 'POST') {
        sendJson(response, 200, store.media.finish(account.id, uploadMatch[1]));
      } else if (!uploadMatch[2] && request.method === 'PUT') {
        const offset = integerParameter(url.searchParams, 'offset', { fallback: -1 });
        const received = store.media.put(account.id, uploadMatch[1], offset, await readChunk(request));
        sendJson(response, 200, { received });
      } else if (!uploadMatch[2] && request.method === 'GET') {
        sendJson(response, 200, store.media.upload(account.id, uploadMatch[1]));
      } else if (!uploadMatch[2] && request.method === 'DELETE') {
        store.media.cancel(account.id, uploadMatch[1]);
        sendJson(response, 200, { ok: true });
      } else {
        throw new HttpError(404, '找不到这个上传接口。');
      }
      return;
    }
    if (route === 'POST /api/whales/typing') {
      typingLimit(String(account.id));
      const body = await readJson(request, 128);
      if (!body || body.typing !== true || Object.keys(body).length !== 1) throw new HttpError(400, '输入状态无效。');
      store.community.turns.typing(account.id);
      sendJson(response, 200, {ok:true});
      return;
    }
    if (!read) {
      const studio = /^\/api\/whales\/[1-9]\d*\/nest\/studio$/u.test(url.pathname);
      (studio ? studioLimit : writeLimit)(String(account.id));
    }
    if (route === 'PUT /api/me') {
      const profile = parseProfile(await readJson(request, profileBodyLimit), HttpError);
      sendJson(response, 200, { account: store.updateProfile(account.id, profile) });
      return;
    }

    const selfAvatar = /^\/api\/attachments\/avatar\/([1-9]\d*)\/([a-f0-9]{24})$/u.exec(url.pathname);
    const memberAvatar = /^\/api\/groups\/([1-9]\d*)\/members\/([1-9]\d*)\/avatar\/([a-f0-9]{24})$/u.exec(url.pathname);
    if (read && (selfAvatar || memberAvatar)) {
      mediaLimit(String(account.id));
      if (memberAvatar) membership(Number(memberAvatar[1]), account);
      const id = Number(selfAvatar?.[1] ?? memberAvatar[2]);
      const allowed = selfAvatar ? id === account.id : store.groupForAccount(Number(memberAvatar[1]), id);
      const avatar = allowed && store.avatar(id, selfAvatar?.[2] ?? memberAvatar[3]);
      if (!avatar) throw new HttpError(404, '找不到这张头像。');
      sendAttachment(request, response, { mime: 'image/jpeg', data: avatar.data });
      return;
    }
    if (read) {
      const timeline = /^\/api\/(?:private\/|groups\/[1-9]\d*\/)?messages$/u.test(url.pathname);
      (timeline ? timelineLimit : url.pathname.includes('/api/whales/') ? mediaLimit : apiLimit)(String(account.id));
    }
    if (await handleCommunity(request, response, url, account)) return;

    const whaleSticker = /^\/api\/attachments\/whale-stickers\/([1-9]\d*)$/u.exec(url.pathname);
    if (read && whaleSticker) {
      const id = Number(whaleSticker[1]);
      const attachment = Number.isSafeInteger(id) ? store.whaleStickerPreview(account.id, id) : null;
      if (!attachment || (!attachment.assetId && !attachment.data)) throw new HttpError(404, '找不到这个表情。');
      await deliverAttachment(request, response, attachment);
      return;
    }
    if (route === 'GET /api/attachments/stickers') {
      sendJson(response, 200, { stickers: store.listUserStickers(account) });
      return;
    }
    if (route === 'POST /api/attachments/stickers') {
      const { attachmentId, uploadId } = await readJson(request);
      let saved;
      if (isAssetId(uploadId) && attachmentId === undefined) {
        saved = store.saveUploadedSticker(account, uploadId);
      } else if (Number.isSafeInteger(attachmentId) && attachmentId > 0 && uploadId === undefined) {
        saved = visibleAttachment(() => store.saveUserSticker(account.id, attachmentId));
      } else {
        throw new HttpError(400, '图片编号有误。');
      }
      if (saved?.missing) throw new HttpError(404, '这张图片无法收藏。');
      if (!saved) throw new HttpError(409, '收藏夹已满，请先移除几个表情。');
      sendJson(response, 200, { saved });
      return;
    }
    const sticker = /^\/api\/attachments\/stickers\/([1-9]\d*)$/u.exec(url.pathname);
    if (sticker && (read || request.method === 'DELETE')) {
      const id = Number(sticker[1]);
      if (!Number.isSafeInteger(id)) throw new HttpError(404, '找不到这个表情。');
      if (read) {
        const attachment = visibleAttachment(() => store.userSticker(account.id, id));
        if (!attachment) throw new HttpError(404, '找不到这个表情。');
        await deliverAttachment(request, response, attachment);
      } else {
        store.deleteUserSticker(account.id, id);
        sendJson(response, 200, { ok: true });
      }
      return;
    }
    const media = /^\/api\/attachments\/([1-9]\d*)$/u.exec(url.pathname);
    if (read && media) {
      mediaLimit(String(account.id));
      const id = Number(media[1]);
      let attachment;
      try {
        attachment = Number.isSafeInteger(id) ? store.attachment(id, account.id) : null;
      } catch (error) {
        if (store.isAccessDenied(error)) throw new HttpError(403, '你没有读取这份附件的权限。');
        throw error;
      }
      if (!attachment) throw new HttpError(404, '找不到这份附件。');
      await deliverAttachment(request, response, attachment);
      return;
    }

    const groupMessages = /^\/api\/groups\/([1-9]\d*)\/messages$/u.exec(url.pathname);
    const groupMembers = /^\/api\/groups\/([1-9]\d*)\/members$/u.exec(url.pathname);
    const groupMember = /^\/api\/groups\/([1-9]\d*)\/members\/([1-9]\d*)$/u.exec(url.pathname);
    const groupInvitations = /^\/api\/groups\/([1-9]\d*)\/invitations$/u.exec(url.pathname);
    const invitationAction = /^\/api\/invitations\/([1-9]\d*)\/(accept|decline)$/u.exec(url.pathname);

    if (route === 'GET /api/messages' || route === 'GET /api/private/messages') {
      const after = integerParameter(url.searchParams, 'after');
      const before = integerParameter(url.searchParams, 'before', { min: 1 });
      const limit = integerParameter(url.searchParams, 'limit', { min: 1, max: 100, fallback: 50 });
      if (after !== undefined && before !== undefined) throw new HttpError(400, '请选择一个分页方向。');
      sendJson(response, 200, {
        replyStatus: store.community.turns.progress(account.id),
        ...store.listConversation({ conversationType: 'private', conversationId: `account:${account.id}`, after, before, limit }),
        selfProfile: profileSummary(account),
      });
      return;
    }
    if (route === 'POST /api/messages' || route === 'POST /api/private/messages') {
      sendJson(response, 200, { message: addPrivateMessage('user', await readJson(request, imageMessageLimit), account) });
      return;
    }
    if (route === 'GET /api/groups') {
      sendJson(response, 200, {
        selfProfile: profileSummary(account),
        groups: store.groupsForAccount(account.id),
        invitations: store.invitationsForEmail(account.email),
      });
      return;
    }
    if (route === 'POST /api/groups') {
      const { name } = await readJson(request);
      try {
        const group = store.createGroup(name, account.id);
        sendJson(response, 200, { group });
      } catch (error) {
        if (error.message === 'invalid_group_name') throw new HttpError(400, '群名称需要填写 1 到 40 个字符。');
        throw error;
      }
      return;
    }
    if (groupMessages && request.method === 'GET') {
      const groupId = Number(groupMessages[1]);
      const group = membership(groupId, account);
      const after = integerParameter(url.searchParams, 'after');
      const before = integerParameter(url.searchParams, 'before', { min: 1 });
      const limit = integerParameter(url.searchParams, 'limit', { min: 1, max: 100, fallback: 50 });
      if (after !== undefined && before !== undefined) throw new HttpError(400, '请选择一个分页方向。');
      sendJson(response, 200, {
        replyStatus: store.community.turns.progress(account.id, groupId),
        ...store.listConversation({
          conversationType: 'group',
          conversationId: String(groupId),
          minimumId: group.joinMessageId,
          after,
          before,
          limit,
        }),
        selfProfile: profileSummary(account),
        profiles: store.groupProfiles(groupId),
      });
      return;
    }
    if (groupMessages && request.method === 'POST') {
      const groupId = Number(groupMessages[1]);
      membership(groupId, account);
      const body = await readJson(request, imageMessageLimit);
      membership(groupId, account);
      sendJson(response, 200, { message: addGroupMessage(groupId, 'user', account, body) });
      return;
    }
    if (groupMembers && request.method === 'GET') {
      const groupId = Number(groupMembers[1]);
      try {
        sendJson(response, 200, { members: store.groupMembers(groupId, account.id) });
      } catch (error) {
        if (store.isAccessDenied(error)) throw new HttpError(404, '找不到这个群聊，或你还没有加入。');
        throw error;
      }
      return;
    }
    if (groupMember && request.method === 'GET') {
      const groupId = Number(groupMember[1]);
      membership(groupId, account);
      const profile = store.groupProfile(groupId, Number(groupMember[2]));
      if (!profile) throw new HttpError(404, '这个成员已不在群里。');
      sendJson(response, 200, { profile });
      return;
    }
    if (groupMember && request.method === 'DELETE') {
      if (!membership(Number(groupMember[1]), account).isOwner) throw new HttpError(403, '只有群主可以移除成员。');
      if (Number(groupMember[2]) === account.id) throw new HttpError(400, '群主不能移除自己。');
      const removed = store.removeGroupMember(Number(groupMember[1]), account.id, Number(groupMember[2]));
      sendJson(response, 200, { ok: true, removed });
      return;
    }
    if (groupInvitations && request.method === 'POST') {
      if (!membership(Number(groupInvitations[1]), account).isOwner) throw new HttpError(403, '只有群主可以邀请成员。');
      const { email } = await readJson(request);
      const normalized = normalizeEmail(email);
      if (!validEmail(normalized)) throw new HttpError(400, '请输入有效的邮箱地址。');
      try {
        const invitation = store.invite(Number(groupInvitations[1]), account, normalized, account.id);
        sendJson(response, 200, { invitation });
      } catch (error) {
        if (store.isAccessDenied(error)) throw new HttpError(404, '找不到这个群聊。');
        throw error;
      }
      return;
    }
    if (route === 'GET /api/invitations') {
      sendJson(response, 200, { invitations: store.invitationsForEmail(account.email) });
      return;
    }
    if (invitationAction && request.method === 'POST') {
      try {
        const result = store.respondInvitation(
          Number(invitationAction[1]),
          account.id,
          invitationAction[2] === 'accept',
        );
        sendJson(response, 200, { ok: true, ...result });
      } catch (error) {
        if (error.message === 'invitation_missing') throw new HttpError(404, '这份邀请已失效。');
        if (store.isAccessDenied(error)) throw new HttpError(404, '这份邀请已失效。');
        if (/UNIQUE constraint failed/u.test(error.message)) throw new HttpError(409, '你已经在群里了。');
        throw error;
      }
      return;
    }
    if (route === 'GET /api/push-key') {
      sendJson(response, 200, { publicKey: config.vapid?.publicKey ?? null });
      return;
    }
    if (route === 'PUT /api/push-subscription') {
      if (!config.vapid) throw new HttpError(503, '服务器尚未配置消息提醒。');
      const subscription = pushSubscription(await readJson(request));
      if (!subscription) throw new HttpError(400, '请使用支持消息提醒的安卓客户端。');
      if (!store.addSubscription(current.digest, subscription)) {
        throw new HttpError(409, '已达到通知设备数量上限。');
      }
      sendJson(response, 200, { ok: true });
      return;
    }
    if (route === 'DELETE /api/push-subscription') {
      const { endpoint } = await readJson(request);
      if (!pushEndpoint(endpoint)) throw new HttpError(400, '消息提醒地址无效。');
      store.removeSubscription(current.digest, endpoint);
      sendJson(response, 200, { ok: true });
      return;
    }
    throw new HttpError(404, '找不到这个页面。');
  }


  const serverOptions = {
    headersTimeout: 10_000,
    requestTimeout: 20_000,
    connectionsCheckingInterval: 5000,
  };
  const publicServer = config.tls
    ? https.createServer({ ...serverOptions, ...config.tls }, guard(publicHandler, logger))
    : http.createServer(serverOptions, guard(publicHandler, logger));

  function listen(server, port, host) {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve(server.address());
      });
    });
  }

  let closing;
  function close() {
    if (!closing) {
      closing = (async () => {
        await Promise.all([worker.stop(), new Promise(resolve => publicServer.close(() => resolve()))]);
        await push.stop();
        store.close();
      })();
    }
    return closing;
  }

  return {
    async start() {
      try {
        const publicAddress = await listen(publicServer, config.publicPort, config.publicBind);
        worker.start();
        push.start();
        return { publicAddress };
      } catch (error) {
        await close();
        throw error;
      }
    },
    close,
  };
}

async function main() {
  const config = loadConfig();
  const app = createChatServer(config);
  await app.start();
  console.log(`鲸语湾 ${config.origin}`);
  process.once('SIGINT', () => { void app.close(); });
  process.once('SIGTERM', () => { void app.close(); });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
