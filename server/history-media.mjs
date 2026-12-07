const itemLimit = 8 * 1024 * 1024;
const eventLimit = 12 * 1024 * 1024;
export const historyBodyLimit = 17 * 1024 * 1024;

function tag(data, start, length) {
  return data.toString('ascii', start, start + length);
}

const signature = {
  'image/jpeg': data => data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff,
  'image/png': data => data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/gif': data => ['GIF87a', 'GIF89a'].includes(tag(data, 0, 6)),
  'image/webp': data => tag(data, 0, 4) === 'RIFF' && tag(data, 8, 4) === 'WEBP',
  'audio/mpeg': data => tag(data, 0, 3) === 'ID3' || (data[0] === 0xff && (data[1] & 0xe6) > 0xe0),
  'audio/wav': data => tag(data, 0, 4) === 'RIFF' && tag(data, 8, 4) === 'WAVE',
  'audio/ogg': data => tag(data, 0, 4) === 'OggS',
  'audio/aac': data => data[0] === 0xff && (data[1] & 0xf6) === 0xf0,
  'audio/mp4': data => tag(data, 4, 4) === 'ftyp',
};

export function historyAttachments(value) {
  if (!Array.isArray(value) || value.length > 16) return null;
  const result = [];
  let total = 0;
  for (const attachment of value) {
    if (!attachment || !['image', 'audio'].includes(attachment.kind)) return null;
    const { kind, mime, data, status } = attachment;
    if (data === undefined && (status === undefined || status === 'unavailable')) {
      result.push({ kind, mime: null, data: null });
      continue;
    }
    if ((status !== undefined && status !== 'available') || typeof mime !== 'string'
        || !mime.startsWith(`${kind}/`) || !Object.hasOwn(signature, mime)
        || typeof data !== 'string' || data.length > Math.ceil(itemLimit / 3) * 4) return null;
    const bytes = Buffer.from(data, 'base64');
    total += bytes.length;
    if (bytes.length < 8 || bytes.length > itemLimit || total > eventLimit
        || bytes.toString('base64') !== data || !signature[mime](bytes)) return null;
    result.push({ kind, mime, data: bytes });
  }
  return result;
}

export function sendAttachment(request, response, { mime, data }) {
  const length = data.length;
  const headers = {
    'Content-Type': mime,
    'Content-Length': length,
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': 'sandbox',
    'Accept-Ranges': 'bytes',
  };
  let body = data;
  let status = 200;
  if (request.headers.range) {
    const range = /^bytes=(\d*)-(\d*)$/u.exec(request.headers.range);
    const suffix = range?.[1] === '';
    const first = suffix ? Math.max(0, length - Number(range[2])) : Number(range?.[1]);
    const last = suffix || range?.[2] === '' ? length - 1 : Math.min(length - 1, Number(range?.[2]));
    if (!range || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first > last || first >= length) {
      response.writeHead(416, { 'Content-Range': `bytes */${length}`, 'Cache-Control': 'private, no-store' });
      response.end();
      return;
    }
    body = data.subarray(first, last + 1);
    headers['Content-Range'] = `bytes ${first}-${last}/${length}`;
    headers['Content-Length'] = body.length;
    status = 206;
  }
  response.writeHead(status, headers);
  response.end(request.method === 'HEAD' ? undefined : body);
}
