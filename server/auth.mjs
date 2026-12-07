import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const codeLifetime = 10 * 60 * 1000;
const dummyHash = 'scrypt$16384$8$1$MDAwMDAwMDAwMDAwMDAwMA$J1p9BEjLTHcfHkXmU5frvHXxnqfXx6ewWmPj8drtR44';

export function normalizeEmail(value) {
  return String(value || '').normalize('NFKC').trim().toLowerCase();
}

export function validEmail(email) {
  return email.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)
    && !/[\r\n\u0000-\u001f\u007f]/u.test(email);
}

export function normalizeDisplayName(value) {
  const name = String(value || '').normalize('NFKC').trim();
  if ([...name].length < 2 || [...name].length > 24 || /[\r\n\u0000-\u001f\u007f]/u.test(name)) {
    throw new Error('invalid_display_name');
  }
  return name;
}

export function validPassword(value) {
  return typeof value === 'string'
    && [...value].length >= 10
    && [...value].length <= 128
    && !/[\r\n\u0000]/u.test(value);
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, 32, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, encoded) {
  const parts = String(encoded || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    await scryptAsync(String(password || ''), Buffer.from('0000000000000000'), 32, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    });
    return false;
  }
  const [, n, r, p, saltValue, keyValue] = parts;
  const expected = Buffer.from(keyValue, 'base64');
  const actual = await scryptAsync(String(password || '').normalize('NFKC'), Buffer.from(saltValue, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: 64 * 1024 * 1024,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function verificationCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function codeDigest(email, purpose, code) {
  return createHash('sha256').update(`${normalizeEmail(email)}\0${purpose}\0${code}`).digest('hex');
}

export function createAuthService({ store, sendMail, logger = console, now = () => Date.now() }) {
  const issuedAt = new Map();

  function checkResend(email, purpose) {
    const key = `${purpose}:${email}`;
    const last = issuedAt.get(key) || 0;
    if (now() - last < 60_000) throw new Error('code_rate_limited');
    issuedAt.set(key, now());
    if (issuedAt.size > 2048) {
      for (const [entry, time] of issuedAt) {
        if (now() - time >= 86_400_000) issuedAt.delete(entry);
      }
    }
  }

  async function login(emailValue, password) {
    const email = normalizeEmail(emailValue);
    const account = store.credentialsByEmail(email);
    const valid = await verifyPassword(password, account?.passwordHash ?? dummyHash);
    return valid && account ? store.accountById(account.id) : null;
  }

  async function register({ email: emailValue, password, displayName: nameValue, bootstrapToken }, bootstrapMatches) {
    const email = normalizeEmail(emailValue);
    if (!validEmail(email) || !validPassword(password)) throw new Error('invalid_registration');
    const displayName = normalizeDisplayName(nameValue);
    const ownerRequired = store.accountCount() === 0;
    if (ownerRequired && !bootstrapMatches(bootstrapToken)) throw new Error('owner_token_invalid');
    if (store.accountByEmail(email)) throw new Error('email_exists');

    const passwordHash = await hashPassword(password);
    try {
      return store.createAccount({
        email,
        displayName,
        passwordHash,
        role: ownerRequired ? 'owner' : 'member',
        bindLegacySessions: ownerRequired,
      });
    } catch (error) {
      if (/UNIQUE constraint failed: accounts\.email/iu.test(String(error?.message))) {
        throw new Error('email_exists');
      }
      throw error;
    }
  }

  async function requestRegistration({ email: emailValue, password, displayName: nameValue, bootstrapToken }, bootstrapMatches) {
    const email = normalizeEmail(emailValue);
    if (!validEmail(email) || !validPassword(password)) throw new Error('invalid_registration');
    const displayName = normalizeDisplayName(nameValue);
    const ownerRequired = store.accountCount() === 0;
    if (ownerRequired && !bootstrapMatches(bootstrapToken)) throw new Error('owner_token_invalid');
    if (store.accountByEmail(email)) return { generic: true };
    checkResend(email, 'register');

    const code = verificationCode();
    const passwordHash = await hashPassword(password);
    store.issueAuthCode({
      email,
      purpose: 'register',
      codeDigest: codeDigest(email, 'register', code),
      payload: {
        passwordHash,
        displayName,
        role: ownerRequired ? 'owner' : 'member',
      },
      expiresAt: now() + codeLifetime,
      createdAt: now(),
    });
    await sendMail({
      type: 'verification',
      email,
      code,
      expiresMinutes: codeLifetime / 60_000,
    });
    return { generic: true };
  }

  async function verifyRegistration(emailValue, submittedCode) {
    const email = normalizeEmail(emailValue);
    if (!validEmail(email) || !/^\d{6}$/u.test(String(submittedCode || ''))) {
      throw new Error('invalid_code');
    }
    const verified = store.verifyAuthCode({
      email,
      purpose: 'register',
      codeDigest: codeDigest(email, 'register', submittedCode),
      now: now(),
    });
    if (!verified.ok) throw new Error(verified.reason);
    const { passwordHash, displayName, role } = verified.payload;
    if (typeof passwordHash !== 'string' || !['owner', 'member'].includes(role)) {
      throw new Error('invalid_registration');
    }
    if (role === 'owner' && store.accountCount() > 0) throw new Error('owner_exists');
    if (role === 'member' && store.accountCount() === 0) throw new Error('owner_required');
    const account = store.createAccount({
      email,
      displayName,
      passwordHash,
      role,
      bindLegacySessions: role === 'owner',
    });
    return account;
  }

  async function requestReset(emailValue) {
    const email = normalizeEmail(emailValue);
    if (!validEmail(email)) return { generic: true };
    const account = store.accountByEmail(email);
    if (!account) return { generic: true };
    checkResend(email, 'reset');
    const code = verificationCode();
    store.issueAuthCode({
      email,
      purpose: 'reset',
      codeDigest: codeDigest(email, 'reset', code),
      payload: {},
      expiresAt: now() + codeLifetime,
      createdAt: now(),
    });
    await sendMail({
      type: 'password-reset',
      email,
      code,
      expiresMinutes: codeLifetime / 60_000,
    });
    return { generic: true };
  }

  async function verifyReset(emailValue, submittedCode, newPassword) {
    const email = normalizeEmail(emailValue);
    if (!validEmail(email) || !/^\d{6}$/u.test(String(submittedCode || '')) || !validPassword(newPassword)) {
      throw new Error('invalid_reset');
    }
    const verified = store.verifyAuthCode({
      email,
      purpose: 'reset',
      codeDigest: codeDigest(email, 'reset', submittedCode),
      now: now(),
    });
    if (!verified.ok) throw new Error(verified.reason);
    const account = store.accountByEmail(email);
    if (!account) throw new Error('invalid_reset');
    const passwordHash = await hashPassword(newPassword);
    store.updatePassword(account.id, passwordHash, { revoke: true });
    logger.info?.('鲸鲸聊天账号密码已重置，旧登录会话已撤销。');
  }

  return { login, register, requestRegistration, verifyRegistration, requestReset, verifyReset };
}
