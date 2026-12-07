import { createECDH } from 'node:crypto';
import webPush from 'web-push';

const payload = JSON.stringify({ title: '鲸鲸', body: '鲸鲸发来一条新消息', url: '/' });

function decodeKey(value, length) {
  if (typeof value !== 'string' || !/^[\w-]+$/u.test(value)) return null;
  const result = Buffer.from(value, 'base64url');
  return result.length === length && result.toString('base64url') === value ? result : null;
}

export function pushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  // Android Chrome's push service. Do not send requests to subscriber-supplied hosts.
  return /^https:\/\/fcm\.googleapis\.com\/fcm\/send\/[\w:.-]+$/u.test(value) ? value : null;
}

export function pushSubscription({ endpoint, keys }) {
  const url = pushEndpoint(endpoint);
  const publicKey = decodeKey(keys?.p256dh, 65);
  if (!url || !decodeKey(keys?.auth, 16) || publicKey?.[0] !== 4) return null;
  try {
    const check = createECDH('prime256v1');
    check.generateKeys();
    check.computeSecret(publicKey);
  } catch {
    return null;
  }
  return { endpoint: url, keys: { auth: keys.auth, p256dh: keys.p256dh } };
}

export function vapidSettings(publicKey, privateKey, subject) {
  if (!publicKey && !privateKey && !subject) return null;
  const publicBytes = decodeKey(publicKey, 65);
  const privateBytes = decodeKey(privateKey, 32);
  if (!publicBytes || !privateBytes || !subject) throw new Error('请同时配置 Web Push 的 VAPID 公钥、私钥和联系地址。');
  const pair = createECDH('prime256v1');
  try {
    pair.setPrivateKey(privateBytes);
    if (!pair.getPublicKey().equals(publicBytes)) throw new Error('key mismatch');
  } catch {
    throw new Error('Web Push 的 VAPID 公钥和私钥不匹配。');
  }
  let url;
  try {
    url = new URL(subject);
  } catch {
    throw new Error('VAPID 联系地址需要使用 mailto: 或 https:。');
  }
  if (!['https:', 'mailto:'].includes(url.protocol) || (url.protocol === 'mailto:' && !url.pathname.includes('@'))) {
    throw new Error('VAPID 联系地址需要使用 mailto: 或 https:。');
  }
  return { publicKey, privateKey, subject };
}

export function createPushQueue({ store, vapid, send = webPush.sendNotification.bind(webPush), logger = console }) {
  let task;
  let timer;

  function kick() {
    if (!vapid || task) return;
    task = (async () => {
      await Promise.all(store.pendingNotifications().map(async (job) => {
        if (!pushEndpoint(job.endpoint)) {
          store.expireSubscription(job);
          return;
        }
        const subscription = { endpoint: job.endpoint, keys: { auth: job.auth, p256dh: job.p256dh } };
        try {
          await send(subscription, payload, {
            vapidDetails: vapid,
            contentEncoding: 'aes128gcm',
            TTL: 1800,
            urgency: 'normal',
            topic: 'whale-chat',
            timeout: 8000,
          });
        } catch (error) {
          const status = error?.statusCode;
          if (status === 404 || status === 410) {
            store.expireSubscription(job);
          } else if (job.attempts >= 4 || (status >= 400 && status < 500 && status !== 429)) {
            store.acknowledgeNotification(job);
            logger.warn('鲸鲸聊天推送送达失败。', Number.isInteger(status) ? status : 'network');
          } else {
            store.postponeNotification(job, 15000 * (2 ** job.attempts));
          }
          return;
        }
        store.acknowledgeNotification(job);
      }));
    })()
      .catch(() => logger.warn('鲸鲸聊天推送队列暂时不可用。'))
      .finally(() => { task = undefined; });
  }

  return {
    kick,
    start() {
      if (vapid && !timer) {
        timer = setInterval(kick, 5000);
        timer.unref();
        kick();
      }
    },
    async stop() {
      clearInterval(timer);
      await task;
    },
  };
}
