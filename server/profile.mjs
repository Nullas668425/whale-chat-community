import { createHash } from 'node:crypto';
import { normalizeDisplayName } from './auth.mjs';

const avatarLimit = 256 * 1024;
export const profileBodyLimit = Math.ceil(avatarLimit / 3) * 4 + 8192;

function validAvatarJpeg(bytes) {
  if (bytes.length < 16 || bytes.readUInt16BE(0) !== 0xffd8
      || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return false;
    const marker = bytes[offset++];
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length >= bytes.length) return false;
    if (marker === 0xda) return frame && length >= 6;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 11 || bytes[offset + 2] !== 8) return false;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (width < 1 || height < 1 || width > 512 || height > 512) return false;
      frame = true;
    }
    offset += length;
  }
  return false;
}

export function parseProfile(body, HttpError) {
  if (Object.keys(body).length === 1 && body.skip === true) return null;
  let displayName;
  try {
    if (typeof body.displayName !== 'string') throw new Error();
    displayName = normalizeDisplayName(body.displayName);
  } catch {
    throw new HttpError(400, '昵称需要填写 2 到 24 个字符。');
  }
  const { gender, birthday, shareGender, shareBirthday } = body;
  const signature = typeof body.signature === 'string' ? body.signature.trim() : null;
  if (!['', 'female', 'male', 'other'].includes(gender) || typeof shareGender !== 'boolean'
      || typeof shareBirthday !== 'boolean') throw new HttpError(400, '请检查资料的填写格式。');
  if (signature === null || [...signature].length > 120 || /[\u0000-\u001f\u007f]/u.test(signature)) {
    throw new HttpError(400, '个性签名最多 120 个字符，请填写单行文字。');
  }
  if (birthday !== '') {
    if (typeof birthday !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(birthday)
        || birthday < '1900-01-01' || birthday > new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format()) {
      throw new HttpError(400, '请输入有效的生日。');
    }
    const date = new Date(birthday + 'T00:00:00Z');
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== birthday) {
      throw new HttpError(400, '请输入有效的生日。');
    }
  }
  let avatar;
  let avatarVersion = null;
  if (Object.hasOwn(body, 'avatar')) {
    if (body.avatar === null) {
      avatar = null;
      avatarVersion = '';
    } else {
      if (typeof body.avatar !== 'string' || body.avatar.length > Math.ceil(avatarLimit / 3) * 4) {
        throw new HttpError(400, '头像文件过大或格式有误。');
      }
      avatar = Buffer.from(body.avatar, 'base64');
      if (avatar.length > avatarLimit || avatar.toString('base64') !== body.avatar || !validAvatarJpeg(avatar)) {
        throw new HttpError(400, '请重新选择一张有效的头像图片。');
      }
      avatarVersion = createHash('sha256').update(avatar).digest('hex').slice(0, 24);
    }
  }
  return { displayName, gender, birthday, signature, shareGender, shareBirthday, avatar, avatarVersion };
}
