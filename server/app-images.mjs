import { createHash } from 'node:crypto';

export const imageLimit = 10 * 1024 * 1024;
export const videoLimit = 200 * 1024 * 1024;
export const imageMessageLimit = Math.ceil(imageLimit / 3) * 4 + 64 * 1024;

function jpegSize(bytes) {
  if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return null;
  for (let offset = 2; offset + 8 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return null;
    const marker = bytes[offset++];
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length || marker === 0xda) return null;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 11) {
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    offset += length;
  }
  return null;
}

export function decodeAppImage(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(imageLimit / 3) * 4) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) return null;
  return appImage(bytes);
}

export function appImage(bytes, measure) {
  if (bytes.length < 18 || bytes.length > imageLimit) return null;
  let mime, size;
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      && bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR'
      && bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND') {
    mime = 'image/png';
    size = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  } else if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)) && bytes.at(-1) === 0x3b) {
    mime = 'image/gif';
    size = [bytes.readUInt16LE(6), bytes.readUInt16LE(8)];
  } else {
    mime = 'image/jpeg';
    size = jpegSize(bytes);
  }
  if (!size || size.some(side => side < 1 || side > 8192) || size[0] * size[1] > 25_000_000) return null;
  measure?.(size[0] * size[1]);
  return { kind: 'image', mime, data: bytes, digest: imageDigest(bytes) };
}

export function imageDigest(data) {
  return createHash('sha256').update(data).digest('hex');
}
