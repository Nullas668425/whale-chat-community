import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { appImage, imageLimit, videoLimit } from './app-images.mjs';

export const partSize = 1024 * 1024;
const expiry = 24 * 60 * 60 * 1000;
export const directStickerBase = 1_000_000_000;

class MediaError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function videoType(first) {
  if (first.length < 16) return null;
  if (first.toString('ascii', 4, 8) === 'ftyp' && first.readUInt32BE(0) >= 16) {
    const brand = first.toString('ascii', 8, 12);
    if (['avif', 'avis', 'heic', 'heix', 'hevc', 'mif1', 'msf1', '3gp4'].includes(brand)) return null;
    return brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  }
  // EBML files can include formats other than WebM. Require the declared type.
  if (first.readUInt32BE(0) === 0x1a45dfa3 && first.subarray(4, 4096).includes(Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]))) {
    return 'video/webm';
  }
  return null;
}

export function migrateMedia(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_media (
      id TEXT PRIMARY KEY,
      accountId INTEGER NOT NULL REFERENCES accounts(id),
      kind TEXT NOT NULL CHECK (kind IN ('image','video')),
      total INTEGER NOT NULL,
      received INTEGER NOT NULL DEFAULT 0,
      mime TEXT,
      digest TEXT,
      updatedAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS app_media_account ON app_media(accountId, updatedAt);
    CREATE TABLE IF NOT EXISTS app_media_parts (
      assetId TEXT NOT NULL REFERENCES app_media(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (assetId, position)
    );
    CREATE TABLE IF NOT EXISTS direct_stickers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      accountId INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      assetId TEXT NOT NULL REFERENCES app_media(id),
      digest TEXT NOT NULL,
      UNIQUE(accountId, digest)
    );
    CREATE INDEX IF NOT EXISTS direct_sticker_asset ON direct_stickers(assetId);
  `);
}

export function mediaStore(db, transaction) {
  const get = db.prepare('SELECT * FROM app_media WHERE id = ?');
  const create = db.prepare('INSERT INTO app_media (id, accountId, kind, total, updatedAt) VALUES (?,?,?,?,?)');
  const busy = db.prepare(`
    SELECT COUNT(*) AS count FROM app_media a WHERE accountId = ?
      AND NOT EXISTS (SELECT 1 FROM attachments WHERE assetId = a.id)
      AND NOT EXISTS (SELECT 1 FROM direct_stickers WHERE assetId = a.id)
  `);
  const expire = db.prepare(`
    DELETE FROM app_media WHERE updatedAt < ?
      AND NOT EXISTS (SELECT 1 FROM attachments WHERE assetId = app_media.id)
      AND NOT EXISTS (SELECT 1 FROM direct_stickers WHERE assetId = app_media.id)
  `);
  const parts = db.prepare('SELECT data FROM app_media_parts WHERE assetId = ? ORDER BY position');
  const part = db.prepare('SELECT data FROM app_media_parts WHERE assetId = ? AND position = ?');
  const write = db.prepare('INSERT INTO app_media_parts (assetId, position, data) VALUES (?,?,?)');
  const progress = db.prepare('UPDATE app_media SET received = ?, updatedAt = ? WHERE id = ?');
  const finish = db.prepare('UPDATE app_media SET mime = ?, digest = ?, updatedAt = ? WHERE id = ?');
  const deleteUpload = db.prepare('DELETE FROM app_media WHERE id = ? AND mime IS NULL');
  const save = db.prepare('INSERT INTO direct_stickers (accountId,assetId,digest) VALUES (?,?,?)');
  const find = db.prepare('SELECT id FROM direct_stickers WHERE accountId = ? AND digest = ?');
  const lookup = db.prepare('SELECT assetId FROM direct_stickers WHERE accountId = ? AND id = ?');
  const list = db.prepare(`
    SELECT s.id, a.mime FROM direct_stickers s JOIN app_media a ON a.id = s.assetId
    WHERE s.accountId = ? ORDER BY s.id DESC
  `);
  const count = db.prepare('SELECT count(*) AS count FROM direct_stickers WHERE accountId = ?');
  const remove = db.prepare('DELETE FROM direct_stickers WHERE accountId = ? AND id = ?');
  let nextCleanup = 0;

  function owned(accountId, id) {
    const row = get.get(id);
    if (!row || row.accountId !== accountId) throw new MediaError(404, '找不到这份上传。');
    return row;
  }

  function fromAsset(row) {
    return row?.mime ? { assetId: row.id, mime: row.mime, kind: row.kind, size: row.total, digest: row.digest } : null;
  }

  return {
    newUpload(accountId, kind, size) {
      const max = kind === 'image' ? imageLimit : kind === 'video' ? videoLimit : 0;
      if (!max || !Number.isSafeInteger(size) || size < 16 || size > max) {
        throw new MediaError(400, '每张图片最多 10 MB，每段视频最多 200 MB。');
      }
      const now = Date.now();
      if (now >= nextCleanup) { expire.run(now - expiry); nextCleanup = now + 60_000; }
      if (busy.get(accountId).count >= 12) throw new MediaError(429, '待发送文件太多，请先发送或取消尚未完成的上传。');
      const id = randomUUID();
      create.run(id, accountId, kind, size, now);
      return { id, received: 0, partSize };
    },
    upload(accountId, id) {
      const row = owned(accountId, id);
      return { id, received: row.received, ready: Boolean(row.mime), partSize };
    },
    put(accountId, id, offset, chunk) {
      const row = owned(accountId, id);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset % partSize !== 0 || offset >= row.total
          || chunk.length !== Math.min(partSize, row.total - offset)) {
        throw new MediaError(400, '上传分块大小或位置不正确。');
      }
      if (offset < row.received) {
        const previous = part.get(id, offset / partSize);
        if (previous && chunk.equals(Buffer.from(previous.data))) return row.received;
      }
      if (row.mime || offset !== row.received) throw new MediaError(409, '请从服务器已收到的位置继续上传。');
      return transaction(() => {
        write.run(id, offset / partSize, chunk);
        const received = offset + chunk.length;
        progress.run(received, Date.now(), id);
        return received;
      });
    },
    finish(accountId, id) {
      const row = owned(accountId, id);
      if (row.mime) return fromAsset(row);
      if (row.total !== row.received) throw new MediaError(409, '文件尚未上传完成。');
      const digest = createHash('sha256');
      let mime;
      if (row.kind === 'image') {
        const bytes = Buffer.concat(parts.all(id).map(item => item.data), row.total);
        mime = appImage(bytes)?.mime;
        digest.update(bytes);
      } else {
        mime = videoType(Buffer.from(part.get(id, 0).data));
        if (mime) for (const item of parts.iterate(id)) digest.update(item.data);
      }
      if (!mime) {
        deleteUpload.run(id);
        throw new MediaError(400, row.kind === 'image' ? '请使用有效的 JPG、PNG 或 GIF 图片。' : '请选择有效的 MP4、MOV 或 WebM 视频。');
      }
      const hash = digest.digest('hex');
      finish.run(mime, hash, Date.now(), id);
      return fromAsset({ ...row, mime, digest: hash });
    },
    cancel(accountId, id) {
      const row = owned(accountId, id);
      if (!row.mime) deleteUpload.run(id);
    },
    ownedAsset(accountId, id) { return fromAsset(owned(accountId, id)); },
    asset(id) { return fromAsset(get.get(id)); },
    imageBytes(id) {
      const asset = fromAsset(get.get(id));
      return asset?.kind === 'image' ? Buffer.concat(parts.all(id).map(item => item.data), asset.size) : null;
    },
    *read(id, start, end) {
      for (let position = Math.floor(start / partSize); position <= Math.floor(end / partSize); position++) {
        const row = part.get(id, position);
        if (!row) throw new Error('Incomplete attachment');
        const base = position * partSize;
        yield row.data.subarray(Math.max(0, start - base), Math.min(partSize, end + 1 - base));
      }
    },
    addSticker(accountId, source, existingCount) {
      const previous = find.get(accountId, source.digest);
      if (previous) return { id: previous.id + directStickerBase, already: true };
      if (existingCount + count.get(accountId).count >= 200) return null;
      const inserted = Number(save.run(accountId, source.assetId, source.digest).lastInsertRowid);
      return { id: inserted + directStickerBase, already: false };
    },
    findSticker(accountId, digest) { return find.get(accountId, digest); },
    countStickers(accountId) { return count.get(accountId).count; },
    getSticker(accountId, id) {
      const row = lookup.get(accountId, id - directStickerBase);
      return row ? fromAsset(get.get(row.assetId)) : null;
    },
    deleteSticker(accountId, id) { remove.run(accountId, id - directStickerBase); },
    listStickers(accountId) { return list.all(accountId).map(row => ({ ...row, id: row.id + directStickerBase })); },
  };
}

export const isAssetId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
export { MediaError };

export async function sendMedia(request, response, attachment, media) {
  const { mime, size, assetId } = attachment;
  const headers = {
    'Content-Type': mime, 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes',
    'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': 'sandbox',
  };
  let first = 0;
  let last = size - 1;
  let status = 200;
  if (request.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(request.headers.range);
    const suffix = match?.[1] === '';
    first = suffix ? Math.max(0, size - Number(match[2])) : Number(match?.[1]);
    last = suffix || match?.[2] === '' ? size - 1 : Math.min(size - 1, Number(match?.[2]));
    if (!match || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first > last || first >= size) {
      response.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size });
      response.end();
      return;
    }
    status = 206;
    headers['Content-Range'] = 'bytes ' + first + '-' + last + '/' + size;
  }
  headers['Content-Length'] = last - first + 1;
  response.writeHead(status, headers);
  if (request.method === 'HEAD') { response.end(); return; }
  await pipeline(Readable.from(media.read(assetId, first, last)), response).catch(error => {
    if (!response.destroyed) response.destroy(error);
  });
}
