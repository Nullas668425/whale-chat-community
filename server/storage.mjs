import { DatabaseSync } from 'node:sqlite';
import { mediaStore, migrateMedia, directStickerBase } from './app-media.mjs';
import { plainWhaleReply } from './community-replies.mjs';
import { imageDigest, imageLimit } from './app-images.mjs';
import { nestStorage } from './nest-memory.mjs';
import { createCommunityData } from './community-data.mjs';

class IdempotencyConflict extends Error {}
class AccessDenied extends Error {}

const OWNER_CONVERSATION = 'owner';

function isoNow(time = Date.now()) {
  return new Date(time).toISOString();
}

function normalizeGroupName(value) {
  const name = String(value || '').normalize('NFKC').trim();
  if (name.length < 1 || [...name].length > 40) throw new Error('invalid_group_name');
  return name;
}

export function createStore(filename, modelKey) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      text TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      clientId TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'qq')),
      sourceId TEXT,
      UNIQUE (role, clientId)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      endpoint TEXT PRIMARY KEY,
      digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
      auth TEXT NOT NULL,
      p256dh TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      messageId INTEGER NOT NULL REFERENCES messages(id),
      endpoint TEXT NOT NULL REFERENCES subscriptions(endpoint) ON DELETE CASCADE,
      dueAt INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (messageId, endpoint)
    );
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    function columns(table) {
      return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
    }
    function addColumn(table, definition) {
      const name = definition.trim().split(/\s+/u, 1)[0];
      if (!columns(table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
    }

    addColumn('messages', "source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'qq'))");
    addColumn('messages', 'sourceId TEXT');
    addColumn('messages', "conversationType TEXT NOT NULL DEFAULT 'private' CHECK (conversationType IN ('private', 'group'))");
    addColumn('messages', `conversationId TEXT NOT NULL DEFAULT '${OWNER_CONVERSATION}'`);
    addColumn('messages', 'senderAccountId INTEGER');
    addColumn('messages', 'speakerName TEXT');
    addColumn('messages', 'whaleId INTEGER');
    addColumn('messages', 'displayClientId TEXT');
    addColumn('sessions', 'accountId INTEGER');

    db.exec(`
      UPDATE messages SET conversationType = 'private' WHERE conversationType IS NULL;
      UPDATE messages SET conversationId = '${OWNER_CONVERSATION}' WHERE conversationId IS NULL;
      UPDATE messages SET displayClientId = clientId WHERE displayClientId IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS message_source_id ON messages(source, sourceId) WHERE sourceId IS NOT NULL;
      CREATE INDEX IF NOT EXISTS message_timeline ON messages(createdAt, id);
      CREATE INDEX IF NOT EXISTS message_conversation_timeline
        ON messages(conversationType, conversationId, id);

      CREATE TABLE IF NOT EXISTS attachments (
        id INTEGER PRIMARY KEY,
        messageId INTEGER NOT NULL REFERENCES messages(id),
        position INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('image', 'audio')),
        mime TEXT,
        data BLOB,
        UNIQUE (messageId, position)
      );

      CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        displayName TEXT NOT NULL,
        passwordHash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
        createdAt TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS single_owner ON accounts(role) WHERE role = 'owner';

      CREATE TABLE IF NOT EXISTS auth_codes (
        id INTEGER PRIMARY KEY,
        email TEXT NOT NULL COLLATE NOCASE,
        purpose TEXT NOT NULL CHECK (purpose IN ('register', 'reset')),
        codeDigest TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        attempts INTEGER NOT NULL DEFAULT 0,
        expiresAt INTEGER NOT NULL,
        createdAt INTEGER NOT NULL,
        consumedAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS auth_code_lookup
        ON auth_codes(email, purpose, createdAt DESC);

      CREATE TABLE IF NOT EXISTS chat_groups (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        createdBy INTEGER NOT NULL REFERENCES accounts(id),
        createdAt TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS group_members (
        groupId INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
        accountId INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        memberRole TEXT NOT NULL CHECK (memberRole IN ('owner', 'member')),
        joinedAt TEXT NOT NULL,
        joinMessageId INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (groupId, accountId)
      );
      CREATE INDEX IF NOT EXISTS group_member_account ON group_members(accountId, joinedAt);

      CREATE TABLE IF NOT EXISTS group_invitations (
        id INTEGER PRIMARY KEY,
        groupId INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
        email TEXT NOT NULL COLLATE NOCASE,
        invitedBy INTEGER NOT NULL REFERENCES accounts(id),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'revoked')),
        createdAt TEXT NOT NULL,
        respondedAt TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_pending_group_invitation
        ON group_invitations(groupId, email) WHERE status = 'pending';
      CREATE INDEX IF NOT EXISTS group_invitation_email
        ON group_invitations(email, status, createdAt DESC);

      CREATE INDEX IF NOT EXISTS pending_notifications ON notifications(dueAt);
    `);
    addColumn('accounts', "gender TEXT NOT NULL DEFAULT ''");
    addColumn('accounts', "birthday TEXT NOT NULL DEFAULT ''");
    addColumn('accounts', "signature TEXT NOT NULL DEFAULT ''");
    addColumn('accounts', 'shareGender INTEGER NOT NULL DEFAULT 0');
    addColumn('accounts', 'shareBirthday INTEGER NOT NULL DEFAULT 0');
    addColumn('accounts', 'profilePending INTEGER NOT NULL DEFAULT 0');
    addColumn('accounts', "avatarVersion TEXT NOT NULL DEFAULT ''");
    db.exec('CREATE TABLE IF NOT EXISTS account_avatars (accountId INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, data BLOB NOT NULL)');
    migrateMedia(db);
    addColumn('attachments', 'digest TEXT');
    addColumn('attachments', 'assetId TEXT REFERENCES app_media(id)');
    addColumn('attachments', 'textOffset INTEGER');
    addColumn('attachments', 'durationMs INTEGER');
    db.exec('CREATE INDEX IF NOT EXISTS attachment_asset ON attachments(assetId)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS saved_stickers (
        id INTEGER PRIMARY KEY,
        library TEXT NOT NULL,
        attachmentId INTEGER NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
        digest TEXT NOT NULL,
        UNIQUE (library, digest)
      );
      CREATE TABLE IF NOT EXISTS qq_imported_stickers (
        id INTEGER PRIMARY KEY,
        digest TEXT NOT NULL UNIQUE,
        mime TEXT NOT NULL,
        data BLOB NOT NULL,
        label TEXT NOT NULL
      );
    `);
    addColumn('saved_stickers', "label TEXT NOT NULL DEFAULT ''");
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  const statements = {
    accountCount: db.prepare('SELECT count(*) AS total FROM accounts'),
    accountByEmail: db.prepare('SELECT * FROM accounts WHERE email = ? COLLATE NOCASE'),
    accountById: db.prepare('SELECT * FROM accounts WHERE id = ?'),
    insertAccount: db.prepare(`
      INSERT INTO accounts (email, displayName, passwordHash, role, createdAt, profilePending)
      VALUES (?, ?, ?, ?, ?, 1)
    `),
    updatePassword: db.prepare('UPDATE accounts SET passwordHash = ? WHERE id = ?'),
    updateDisplayName: db.prepare('UPDATE accounts SET displayName = ? WHERE id = ?'),
    updateProfile: db.prepare(`
      UPDATE accounts SET displayName = ?, gender = ?, birthday = ?, signature = ?,
        shareGender = ?, shareBirthday = ?, avatarVersion = COALESCE(?, avatarVersion), profilePending = 0
      WHERE id = ?
    `),
    completeProfile: db.prepare('UPDATE accounts SET profilePending = 0 WHERE id = ?'),
    putAvatar: db.prepare(`
      INSERT INTO account_avatars (accountId, data) VALUES (?, ?)
      ON CONFLICT(accountId) DO UPDATE SET data = excluded.data
    `),
    removeAvatar: db.prepare('DELETE FROM account_avatars WHERE accountId = ?'),
    readAvatar: db.prepare(`
      SELECT av.data FROM account_avatars av JOIN accounts a ON a.id = av.accountId
      WHERE av.accountId = ? AND a.avatarVersion = ?
    `),
    clearAuthCodes: db.prepare(`
      UPDATE auth_codes SET consumedAt = ?
      WHERE email = ? COLLATE NOCASE AND purpose = ? AND consumedAt IS NULL
    `),
    insertAuthCode: db.prepare(`
      INSERT INTO auth_codes (email, purpose, codeDigest, payload, expiresAt, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    latestAuthCode: db.prepare(`
      SELECT * FROM auth_codes
      WHERE email = ? COLLATE NOCASE AND purpose = ? AND consumedAt IS NULL
      ORDER BY createdAt DESC, id DESC LIMIT 1
    `),
    markAuthAttempt: db.prepare('UPDATE auth_codes SET attempts = attempts + 1 WHERE id = ?'),
    consumeAuthCode: db.prepare('UPDATE auth_codes SET consumedAt = ? WHERE id = ? AND consumedAt IS NULL'),

    findMessage: db.prepare(`
      SELECT * FROM messages
      WHERE role = ? AND clientId = ? AND conversationType = ? AND conversationId = ?
    `),
    findHistory: db.prepare('SELECT * FROM messages WHERE source = ? AND sourceId = ?'),
    insertMessage: db.prepare(`
      INSERT INTO messages
        (role, text, createdAt, clientId, source, sourceId, conversationType,
         conversationId, senderAccountId, speakerName, displayClientId, whaleId)
      VALUES (?, ?, ?, ?, 'app', NULL, ?, ?, ?, ?, ?, ?)
    `),
    insertHistory: db.prepare(`
      INSERT INTO messages
        (role, text, createdAt, clientId, source, sourceId, conversationType,
         conversationId, senderAccountId, speakerName, displayClientId)
      VALUES (?, ?, ?, ?, ?, ?, 'private', '${OWNER_CONVERSATION}', NULL, NULL, ?)
    `),
    completeText: db.prepare("UPDATE messages SET text = ? WHERE id = ? AND text = ''"),

    newest: db.prepare(`
      SELECT * FROM messages
      WHERE conversationType = ? AND conversationId = ? AND id > ?
      ORDER BY createdAt DESC, id DESC LIMIT ?
    `),
    through: db.prepare(`
      SELECT * FROM messages WHERE conversationType = ? AND conversationId = ? AND id > ? AND id <= ?
      ORDER BY id DESC LIMIT ?
    `),
    earlier: db.prepare(`
      SELECT message.* FROM messages AS message JOIN messages AS anchor ON anchor.id = ?
      WHERE message.conversationType = ? AND message.conversationId = ?
        AND message.id > ? AND (message.createdAt, message.id) < (anchor.createdAt, anchor.id)
      ORDER BY message.createdAt DESC, message.id DESC LIMIT ?
    `),
    later: db.prepare(`
      SELECT * FROM messages
      WHERE conversationType = ? AND conversationId = ? AND id > ?
      ORDER BY id LIMIT ?
    `),
    highWater: db.prepare(`
      SELECT coalesce(max(id), 0) AS id FROM messages
      WHERE conversationType = ? AND conversationId = ?
    `),
    privateInbox: db.prepare(`
      SELECT * FROM messages
      WHERE role = 'user' AND source = 'app' AND sourceId IS NULL
        AND conversationType = 'private' AND conversationId = '${OWNER_CONVERSATION}' AND id > ?
      ORDER BY id LIMIT ?
    `),
    groupInbox: db.prepare(`
      SELECT * FROM messages
      WHERE role = 'user' AND source = 'app'
        AND conversationType = 'group' AND conversationId = ? AND id > ?
      ORDER BY id LIMIT ?
    `),
    recentHistory: db.prepare(`
      SELECT * FROM messages
      WHERE source = 'qq' OR (source = 'app' AND conversationType = 'private' AND conversationId = '${OWNER_CONVERSATION}')
      ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?
    `),
    historyMatches: db.prepare(`
      SELECT * FROM messages
      WHERE (source = 'qq' OR (source = 'app' AND conversationType = 'private' AND conversationId = '${OWNER_CONVERSATION}'))
        AND instr(lower(text), lower(?)) > 0
      ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?
    `),
    messageAttachments: db.prepare(`
      SELECT id, CASE WHEN mime LIKE 'video/%' THEN 'video' ELSE kind END AS kind, mime, textOffset, durationMs, digest,
        (data IS NOT NULL OR assetId IS NOT NULL) AS available
      FROM attachments WHERE messageId = ? ORDER BY position
    `),
    readAttachment: db.prepare(`
      SELECT CASE WHEN a.mime LIKE 'video/%' THEN 'video' ELSE a.kind END AS kind,
        a.mime, a.data, a.assetId, a.digest, a.messageId, m.conversationType, m.conversationId, m.createdAt,
        gm.memberRole AS memberRole, gm.joinMessageId
      FROM attachments a
      JOIN messages m ON m.id = a.messageId
      LEFT JOIN group_members gm
        ON m.conversationType = 'group' AND gm.groupId = CAST(m.conversationId AS INTEGER) AND gm.accountId = ?
      WHERE a.id = ? AND (a.data IS NOT NULL OR a.assetId IS NOT NULL)
    `),
    insertAppMedia: db.prepare(`
      INSERT INTO attachments (messageId, position, kind, mime, data, digest, assetId, textOffset, durationMs)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    appImageForBridge: db.prepare(`
      SELECT a.id, a.mime, a.data, a.digest, a.assetId
      FROM attachments a JOIN messages m ON m.id = a.messageId
      WHERE a.id = ? AND m.id = ? AND a.kind = 'image' AND a.mime LIKE 'image/%'
        AND (a.data IS NOT NULL OR a.assetId IS NOT NULL)
        AND m.source = 'app' AND m.role = 'user' AND m.conversationType = ? AND m.conversationId = ?
        AND (m.conversationType = 'private' OR EXISTS (SELECT 1 FROM chat_groups g WHERE g.id = CAST(m.conversationId AS INTEGER)))
    `),
    findSticker: db.prepare('SELECT id FROM saved_stickers WHERE library = ? AND digest = ?'),
    countStickers: db.prepare('SELECT count(*) AS count FROM saved_stickers WHERE library = ?'),
    insertSticker: db.prepare('INSERT INTO saved_stickers (library, attachmentId, digest, label) VALUES (?, ?, ?, ?)'),
    appStickerList: db.prepare('SELECT id, label FROM saved_stickers WHERE library = ? ORDER BY id DESC'),
    appStickerImage: db.prepare(`
      SELECT a.mime, a.data, a.assetId, s.digest FROM saved_stickers s
      JOIN attachments a ON a.id = s.attachmentId WHERE s.library = ? AND s.id = ?
    `),
    findImportedSticker: db.prepare('SELECT id FROM qq_imported_stickers WHERE digest = ?'),
    insertImportedSticker: db.prepare('INSERT INTO qq_imported_stickers (digest, mime, data, label) VALUES (?, ?, ?, ?)'),
    importedStickerList: db.prepare('SELECT id, label FROM qq_imported_stickers ORDER BY id DESC'),
    importedStickerImage: db.prepare('SELECT mime, data, digest FROM qq_imported_stickers WHERE id = ?'),
    relinkSticker: db.prepare('UPDATE saved_stickers SET attachmentId = ? WHERE library = ? AND id = ?'),
    deleteSticker: db.prepare('DELETE FROM saved_stickers WHERE library = ? AND id = ?'),
    labelSticker: db.prepare('UPDATE saved_stickers SET label = ? WHERE library = ? AND id = ?'),
    getSticker: db.prepare('SELECT attachmentId, digest FROM saved_stickers WHERE library = ? AND id = ?'),
    listUserStickers: db.prepare(`
      SELECT s.id, a.mime FROM saved_stickers s
      JOIN attachments a ON a.id = s.attachmentId
      JOIN messages m ON m.id = a.messageId
      LEFT JOIN group_members gm ON m.conversationType = 'group'
        AND gm.groupId = CAST(m.conversationId AS INTEGER) AND gm.accountId = ?
      WHERE s.library = ? AND (
        (m.conversationType = 'private' AND m.conversationId = ?) OR (gm.accountId IS NOT NULL AND m.id > gm.joinMessageId)
      )
      ORDER BY s.id DESC
    `),
    upsertAttachment: db.prepare(`
      INSERT INTO attachments (messageId, position, kind, mime, data) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(messageId, position) DO UPDATE SET mime = excluded.mime, data = excluded.data
      WHERE attachments.data IS NULL AND excluded.data IS NOT NULL AND attachments.kind = excluded.kind
    `),

    expireSessions: db.prepare('DELETE FROM sessions WHERE expiresAt <= ?'),
    revokeAccountSessions: db.prepare('DELETE FROM sessions WHERE accountId = ?'),
    insertSession: db.prepare('INSERT INTO sessions (digest, version, expiresAt, accountId) VALUES (?, ?, ?, ?)'),
    findSessionAccount: db.prepare(`
      SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.accountId
      WHERE s.digest = ? AND s.expiresAt > ?
    `),
    bindLegacySessions: db.prepare('UPDATE sessions SET accountId = ? WHERE accountId IS NULL'),
    removeSession: db.prepare('DELETE FROM sessions WHERE digest = ?'),

    subscriptionCount: db.prepare('SELECT count(*) AS total FROM subscriptions WHERE endpoint <> ?'),
    upsertSubscription: db.prepare(`
      INSERT INTO subscriptions (endpoint, digest, auth, p256dh) VALUES (?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET digest = excluded.digest, auth = excluded.auth, p256dh = excluded.p256dh
    `),
    removeSubscription: db.prepare('DELETE FROM subscriptions WHERE endpoint = ? AND digest = ?'),
    enqueuePrivate: db.prepare(`
      INSERT OR IGNORE INTO notifications (messageId, endpoint, dueAt)
      SELECT ?, endpoint, ? FROM subscriptions s
      JOIN sessions ss ON ss.digest = s.digest
      JOIN accounts a ON a.id = ss.accountId AND ('account:' || a.id) = ?
      WHERE ss.expiresAt > ?
    `),
    enqueueGroup: db.prepare(`
      INSERT OR IGNORE INTO notifications (messageId, endpoint, dueAt)
      SELECT ?, endpoint, ? FROM subscriptions s
      JOIN sessions ss ON ss.digest = s.digest
      JOIN group_members gm ON gm.accountId = ss.accountId AND gm.groupId = ?
      WHERE ss.expiresAt > ? AND gm.joinMessageId < ?
    `),
    pending: db.prepare(`
      SELECT n.messageId, n.endpoint, n.attempts, s.auth, s.p256dh
      FROM notifications n JOIN subscriptions s USING (endpoint)
      WHERE n.dueAt <= ? ORDER BY n.dueAt, n.messageId LIMIT 8
    `),
    delivered: db.prepare('DELETE FROM notifications WHERE messageId = ? AND endpoint = ?'),
    expired: db.prepare('DELETE FROM subscriptions WHERE endpoint = ? AND auth = ? AND p256dh = ?'),
    defer: db.prepare(`
      UPDATE notifications SET attempts = attempts + 1, dueAt = ?
      WHERE messageId = ? AND endpoint = ?
    `),

    insertGroup: db.prepare('INSERT INTO chat_groups (name, createdBy, createdAt) VALUES (?, ?, ?)'),
    insertGroupMember: db.prepare(`
      INSERT INTO group_members (groupId, accountId, memberRole, joinedAt, joinMessageId)
      VALUES (?, ?, ?, ?, ?)
    `),
    groupById: db.prepare('SELECT * FROM chat_groups WHERE id = ?'),
    groupMember: db.prepare(`
      SELECT g.*, gm.memberRole, gm.joinedAt, gm.joinMessageId
      FROM chat_groups g JOIN group_members gm ON gm.groupId = g.id
      WHERE g.id = ? AND gm.accountId = ?
    `),
    groupsForAccount: db.prepare(`
      SELECT g.id, g.name, gm.memberRole, gm.joinedAt,
        (SELECT max(m.id) FROM messages m WHERE m.conversationType = 'group'
          AND m.conversationId = CAST(g.id AS TEXT) AND m.id > gm.joinMessageId) AS lastMessageId,
        (SELECT count(*) FROM group_members x WHERE x.groupId = g.id) AS memberCount
      FROM chat_groups g JOIN group_members gm ON gm.groupId = g.id
      WHERE gm.accountId = ?
      ORDER BY coalesce(lastMessageId, 0) DESC, g.id DESC
    `),
    allGroups: db.prepare(`
      SELECT g.id, g.name,
        (SELECT max(m.id) FROM messages m
          WHERE m.conversationType = 'group' AND m.conversationId = CAST(g.id AS TEXT)) AS lastMessageId
      FROM chat_groups g ORDER BY g.id
    `),
    groupProfiles: db.prepare(`
      SELECT a.id, a.displayName, a.avatarVersion
      FROM group_members gm JOIN accounts a ON a.id = gm.accountId
      WHERE gm.groupId = ? ORDER BY a.id
    `),
    groupProfile: db.prepare(`
      SELECT a.id, a.displayName, a.avatarVersion, a.gender, a.birthday, a.signature,
        a.shareGender, a.shareBirthday, gm.memberRole
      FROM group_members gm JOIN accounts a ON a.id = gm.accountId
      WHERE gm.groupId = ? AND gm.accountId = ?
    `),
    groupMembers: db.prepare(`
      SELECT a.id, a.email, a.displayName, gm.memberRole, gm.joinedAt
      FROM group_members gm JOIN accounts a ON a.id = gm.accountId
      WHERE gm.groupId = ? ORDER BY gm.memberRole = 'owner' DESC, gm.joinedAt, a.id
    `),
    removeGroupMember: db.prepare("DELETE FROM group_members WHERE groupId = ? AND accountId = ? AND memberRole <> 'owner'"),
    insertInvitation: db.prepare(`
      INSERT INTO group_invitations (groupId, email, invitedBy, createdAt)
      VALUES (?, ?, ?, ?)
    `),
    invitationsForEmail: db.prepare(`
      SELECT i.id, i.groupId, g.name AS groupName, a.displayName AS inviterName, i.createdAt, i.status
      FROM group_invitations i
      JOIN chat_groups g ON g.id = i.groupId
      JOIN accounts a ON a.id = i.invitedBy
      WHERE i.email = ? COLLATE NOCASE AND i.status = 'pending'
      ORDER BY i.createdAt, i.id
    `),
    invitationByIdForEmail: db.prepare(`
      SELECT * FROM group_invitations
      WHERE id = ? AND email = ? COLLATE NOCASE AND status = 'pending'
    `),
    invitationById: db.prepare('SELECT * FROM group_invitations WHERE id = ?'),
    respondInvitation: db.prepare(`
      UPDATE group_invitations SET status = ?, respondedAt = ?
      WHERE id = ? AND email = ? COLLATE NOCASE AND status = 'pending'
    `),
    pendingInvitationForGroupEmail: db.prepare(`
      SELECT * FROM group_invitations
      WHERE groupId = ? AND email = ? COLLATE NOCASE AND status = 'pending'
    `),
    revokeInvitation: db.prepare(`
      UPDATE group_invitations SET status = 'revoked', respondedAt = ?
      WHERE id = ? AND status = 'pending'
    `),
    highWaterGroup: db.prepare(`
      SELECT coalesce(max(id), 0) AS id FROM messages
      WHERE conversationType = 'group' AND conversationId = ?
    `),
  };

  function transaction(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function profileSummary(row, groupId) {
    const prefix = groupId === undefined
      ? `/api/attachments/avatar/${row.id}`
      : `/api/groups/${groupId}/members/${row.id}/avatar`;
    return {
      id: row.id,
      displayName: row.displayName,
      avatarUrl: row.avatarVersion ? `${prefix}/${row.avatarVersion}` : '',
    };
  }

  function accountView(row) {
    if (!row) return null;
    return {
      ...profileSummary(row),
      email: row.email,
      gender: row.gender,
      birthday: row.birthday,
      signature: row.signature,
      shareGender: Boolean(row.shareGender),
      shareBirthday: Boolean(row.shareBirthday),
      profilePending: Boolean(row.profilePending),
      role: row.role,
      createdAt: row.createdAt,
      isOwner: row.role === 'owner',
    };
  }

  function groupIdText(groupId) {
    const id = Number(groupId);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('invalid_group');
    return String(id);
  }

  function scopedClientId(type, id, clientId) {
    return `${type}:${id}:${clientId}`;
  }

  const media = mediaStore(db, transaction);
  const community = createCommunityData(db, transaction, modelKey);

  function describe(row) {
    const { id, role, text, createdAt, source, sourceId, displayClientId, clientId,
      conversationType, conversationId, senderAccountId, speakerName, whaleId } = row;
    const attachments = statements.messageAttachments.all(id).map(attachment => ({
      kind: attachment.kind,
      ...(attachment.available && attachment.mime ? {
        id: attachment.id,
        ...(attachment.textOffset === null ? {} : { offset: attachment.textOffset }),
        ...(attachment.durationMs === null ? {} : { durationMs: attachment.durationMs }),
        mime: attachment.mime,
        url: `/api/attachments/${attachment.id}`,
      } : {}),
      status: attachment.available && attachment.mime ? 'available' : 'unavailable',
    }));
    return {
      id,
      role,
      text: role === 'assistant' && whaleId != null ? plainWhaleReply(text, speakerName) : text,
      createdAt,
      source,
      conversationType,
      conversationId,
      ...(senderAccountId === null ? {} : { senderAccountId }),
      ...(speakerName ? { speakerName } : {}),
      ...(whaleId ? { whaleId } : {}),
      ...(sourceId === null ? { clientId: displayClientId ?? clientId } : {}),
      attachments,
    };
  }

  function userLibrary(id) {
    return 'account:' + id;
  }

  function appLibrary(conversationType, conversationId) {
    return 'whale:' + conversationType + ':' + conversationId;
  }

  function whaleLibrary(whaleId, membershipId) {
    return `community-whale:${whaleId}:${membershipId ?? 'private'}`;
  }

  function whaleStickerLibraries(accountId, privateOnly = false) {
    const whale = community.ownWhale(accountId);
    if (!whale) return [];
    const libraries = [{ name: '私聊', library: whaleLibrary(whale.id, null) }];
    if (privateOnly) return libraries;
    const groups = db.prepare(`SELECT gw.id, g.name FROM group_whales gw JOIN chat_groups g ON g.id = gw.groupId
      JOIN group_members gm ON gm.groupId = g.id AND gm.accountId = ? WHERE gw.whaleId = ?`).all(accountId, whale.id);
    return [...libraries,
      ...groups.map(group => ({ name: group.name, library: whaleLibrary(whale.id, group.id) }))];
  }

  function loadWhaleSticker(library, id) {
    return statements.appStickerImage.get(library, id);
  }

  function saveSticker(library, attachmentId, digest, label = '') {
    const existing = statements.findSticker.get(library, digest);
    if (existing) return { id: existing.id, already: true };
    if (statements.countStickers.get(library).count >= 200) return null;
    const inserted = statements.insertSticker.run(library, attachmentId, digest, label);
    return { id: Number(inserted.lastInsertRowid), already: false };
  }

  function enqueueNotification(messageId, conversationType, conversationId) {
    const now = Date.now();
    if (conversationType === 'private') {
      statements.enqueuePrivate.run(messageId, now, conversationId, now);
    } else {
      statements.enqueueGroup.run(messageId, now, Number(conversationId), now, messageId);
    }
  }

  return {
    community,
    accountCount() {
      return Number(statements.accountCount.get().total);
    },
    owner() {
      return accountView(db.prepare("SELECT * FROM accounts WHERE role = 'owner'").get());
    },
    accountByEmail(email) {
      return accountView(statements.accountByEmail.get(email));
    },
    credentialsByEmail(email) {
      return statements.accountByEmail.get(email) ?? null;
    },
    accountById(id) {
      return accountView(statements.accountById.get(id));
    },
    createAccount({ email, displayName, passwordHash, role, bindLegacySessions = false }) {
      return transaction(() => {
        if (role === 'owner' && Number(statements.accountCount.get().total) > 0) {
          throw new Error('owner_exists');
        }
        if (role === 'member' && Number(statements.accountCount.get().total) === 0) {
          throw new Error('owner_required');
        }
        const createdAt = isoNow();
        const { lastInsertRowid } = statements.insertAccount.run(
          email, displayName, passwordHash, role, createdAt,
        );
        if (bindLegacySessions && role === 'owner') statements.bindLegacySessions.run(lastInsertRowid);
        return accountView(statements.accountById.get(lastInsertRowid));
      });
    },
    updatePassword(accountId, passwordHash, { revoke = false } = {}) {
      transaction(() => {
        statements.updatePassword.run(passwordHash, accountId);
        if (revoke) statements.revokeAccountSessions.run(accountId);
      });
    },
    updateDisplayName(accountId, displayName) {
      statements.updateDisplayName.run(displayName, accountId);
    },
    updateProfile(accountId, profile) {
      return transaction(() => {
        if (profile === null) {
          statements.completeProfile.run(accountId);
        } else {
          const { displayName, gender, birthday, signature, shareGender, shareBirthday, avatar, avatarVersion } = profile;
          statements.updateProfile.run(displayName, gender, birthday, signature,
            Number(shareGender), Number(shareBirthday), avatarVersion, accountId);
          if (avatar === null) statements.removeAvatar.run(accountId);
          else if (avatar) statements.putAvatar.run(accountId, avatar);
        }
        return accountView(statements.accountById.get(accountId));
      });
    },
    avatar(accountId, version) {
      return statements.readAvatar.get(accountId, version);
    },
    groupProfiles(groupId) {
      return statements.groupProfiles.all(groupId).map(row => profileSummary(row, groupId));
    },
    groupProfile(groupId, accountId) {
      const row = statements.groupProfile.get(groupId, accountId);
      if (!row) return null;
      return {
        ...profileSummary(row, groupId),
        memberRole: row.memberRole,
        gender: row.shareGender ? row.gender : '',
        birthday: row.shareBirthday ? row.birthday.slice(5) : '',
        signature: row.signature,
      };
    },
    issueAuthCode({ email, purpose, codeDigest, payload, expiresAt, createdAt = Date.now() }) {
      return transaction(() => {
        statements.clearAuthCodes.run(createdAt, email, purpose);
        const { lastInsertRowid } = statements.insertAuthCode.run(
          email, purpose, codeDigest, JSON.stringify(payload || {}), expiresAt, createdAt,
        );
        return Number(lastInsertRowid);
      });
    },
    verifyAuthCode({ email, purpose, codeDigest, now = Date.now() }) {
      return transaction(() => {
        const row = statements.latestAuthCode.get(email, purpose);
        if (!row) return { ok: false, reason: 'missing' };
        if (row.expiresAt <= now) return { ok: false, reason: 'expired' };
        if (row.attempts >= 5) return { ok: false, reason: 'attempts' };
        statements.markAuthAttempt.run(row.id);
        if (row.codeDigest !== codeDigest) {
          return { ok: false, reason: row.attempts + 1 >= 5 ? 'attempts' : 'incorrect' };
        }
        if (!statements.consumeAuthCode.run(now, row.id).changes) {
          return { ok: false, reason: 'missing' };
        }
        let payload = {};
        try { payload = JSON.parse(row.payload); } catch { payload = {}; }
        return { ok: true, id: row.id, payload };
      });
    },

    addMessage({
      conversationType,
      conversationId,
      role,
      clientId,
      displayClientId,
      text,
      senderAccountId = null,
      speakerName = null,
      whaleId = null,
      notify = false,
      image = null,
      mediaParts = image ? [image] : [],
    }, onInsert) {
      return transaction(() => {
        const scoped = scopedClientId(conversationType, conversationId, clientId);
        let message = statements.findMessage.get(role, scoped, conversationType, conversationId);
        if (message) {
          const previous = statements.messageAttachments.all(message.id);
          if (message.text !== text || previous.length !== mediaParts.length || previous.some((item, index) =>
            item.digest !== mediaParts[index].digest || item.kind !== mediaParts[index].kind
            || item.textOffset !== (mediaParts[index].offset ?? null))) {
            throw new IdempotencyConflict();
          }
        }
        if (!message) {
          const createdAt = isoNow();
          const { lastInsertRowid: id } = statements.insertMessage.run(
            role, text, createdAt, scoped, conversationType, conversationId,
            senderAccountId, speakerName, displayClientId ?? clientId, whaleId,
          );
          message = {
            id,
            role,
            text,
            createdAt,
            clientId: scoped,
            displayClientId: displayClientId ?? clientId,
            source: 'app',
            sourceId: null,
            conversationType,
            conversationId,
            senderAccountId,
            speakerName,
            whaleId,
          };
          mediaParts.forEach((item, position) => statements.insertAppMedia.run(
            id, position, item.kind === 'audio' ? 'audio' : 'image', item.mime,
            item.data ?? null, item.digest, item.assetId ?? null, item.offset ?? null, item.durationMs ?? null,
          ));
          if (notify && role === 'assistant') {
            enqueueNotification(id, conversationType, conversationId);
          }
          if (onInsert) onInsert(message);
        }
        return describe(message);
      });
    },
    isConflict(error) {
      return error instanceof IdempotencyConflict;
    },
    nest: nestStorage(db),
    isAccessDenied(error) {
      return error instanceof AccessDenied;
    },
    addHistory({ source, sourceId, role, text, createdAt, attachments }) {
      return transaction(() => {
        let message = statements.findHistory.get(source, sourceId);
        if (message && message.role !== role) throw new IdempotencyConflict();
        if (!message) {
          const clientId = `~history:${source}:${sourceId}`;
          const { lastInsertRowid: id } = statements.insertHistory.run(
            role, text, createdAt, clientId, source, sourceId, clientId,
          );
          message = {
            id, source, sourceId, role, text, createdAt, clientId,
            displayClientId: clientId, conversationType: 'private',
            conversationId: OWNER_CONVERSATION, senderAccountId: null, speakerName: null,
          };
        } else if (!message.text && text) {
          statements.completeText.run(text, message.id);
          message.text = text;
        }
        for (const [position, attachment] of attachments.entries()) {
          statements.upsertAttachment.run(
            message.id, position, attachment.kind, attachment.mime, attachment.data,
          );
        }
        return describe(message);
      });
    },
    listConversation({ conversationType, conversationId, minimumId = 0, after, before, through, limit }) {
      if (after !== undefined) {
        const cursor = Math.max(after, minimumId);
        const rows = statements.later.all(conversationType, conversationId, cursor, limit + 1);
        const messages = rows.slice(0, limit).map(describe);
        return {
          messages,
          hasMore: rows.length > limit,
          cursor: statements.highWater.get(conversationType, conversationId).id,
        };
      }
      const rows = through !== undefined
        ? statements.through.all(conversationType, conversationId, minimumId, through, limit + 1)
        : before === undefined
        ? statements.newest.all(conversationType, conversationId, minimumId, limit + 1)
        : statements.earlier.all(before, conversationType, conversationId, minimumId, limit + 1);
      return {
        messages: rows.slice(0, limit).reverse().map(describe),
        hasMore: rows.length > limit,
        cursor: statements.highWater.get(conversationType, conversationId).id,
      };
    },
    inbox(after, limit) {
      return statements.privateInbox.all(after, limit).map(describe);
    },
    groupInbox(groupId, after, limit) {
      return statements.groupInbox.all(groupIdText(groupId), after, limit).map(describe);
    },
    history({ query, limit, offset }) {
      const rows = query
        ? statements.historyMatches.all(query, limit + 1, offset)
        : statements.recentHistory.all(limit + 1, offset);
      const messages = rows.slice(0, limit).reverse()
        .map(row => ({ ...describe(row), ...(row.sourceId === null ? {} : { sourceId: row.sourceId }) }));
      return { messages, hasMore: rows.length > limit };
    },
    attachment(id, accountId) {
      const row = statements.readAttachment.get(accountId, id);
      if (!row) return null;
      const account = statements.accountById.get(accountId);
      if (!account) return null;
      if (row.conversationType === 'private') {
        if (row.conversationId !== `account:${accountId}`) throw new AccessDenied();
        return row;
      }
      if (!row.memberRole || Number(row.joinMessageId) >= Number(row.messageId)) throw new AccessDenied();
      return row;
    },

    media,
    listUserStickers(account) {
      return [...media.listStickers(account.id),
        ...statements.listUserStickers.all(account.id, userLibrary(account.id), `account:${account.id}`)]
        .map(({ id, mime }) => ({ id, mime, kind: 'image', status: 'available', url: '/api/attachments/stickers/' + id }));
    },
    saveUploadedSticker(account, uploadId) {
      const asset = media.ownedAsset(account.id, uploadId);
      if (asset?.kind !== 'image') return { missing: true };
      const library = userLibrary(account.id);
      return transaction(() => {
        const existing = statements.findSticker.get(library, asset.digest);
        if (existing) {
          try {
            if (this.userSticker(account.id, existing.id)) return { id: existing.id, already: true };
          } catch (error) {
            if (!(error instanceof AccessDenied)) throw error;
          }
        }
        return media.addSticker(account.id, asset, statements.countStickers.get(library).count);
      });
    },
    userSticker(accountId, id) {
      if (id > directStickerBase) return media.getSticker(accountId, id);
      const entry = statements.getSticker.get(userLibrary(accountId), id);
      if (!entry) return null;
      const row = this.attachment(entry.attachmentId, accountId);
      return row ? { ...row, digest: entry.digest } : null;
    },
    saveUserSticker(accountId, id) {
      const row = this.attachment(id, accountId);
      if (!row || row.kind !== 'image' || (row.data?.length ?? media.asset(row.assetId)?.size ?? Infinity) > imageLimit
          || !['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(row.mime)) return { missing: true };
      return transaction(() => {
        const library = userLibrary(accountId);
        const digest = row.digest ?? imageDigest(row.data);
        const direct = media.findSticker(accountId, digest);
        if (direct) return { id: direct.id + directStickerBase, already: true };
        if (!statements.findSticker.get(library, digest)
            && statements.countStickers.get(library).count + media.countStickers(accountId) >= 200) return null;
        const saved = saveSticker(library, id, digest);
        if (saved?.already) {
          try {
            if (this.userSticker(accountId, saved.id)) return saved;
          } catch (error) {
            if (!(error instanceof AccessDenied)) throw error;
          }
          statements.relinkSticker.run(id, library, saved.id);
        }
        return saved;
      });
    },
    deleteUserSticker(accountId, id) {
      if (id > directStickerBase) media.deleteSticker(accountId, id);
      else statements.deleteSticker.run(userLibrary(accountId), id);
    },
    bridgeImage(conversationType, conversationId, messageId, attachmentId) {
      const row = statements.appImageForBridge.get(attachmentId, messageId, conversationType, conversationId);
      if (!row) return null;
      const data = row.data ?? media.imageBytes(row.assetId);
      if (!data || data.length > imageLimit) return null;
      const library = appLibrary(conversationType, conversationId);
      const digest = row.digest ?? imageDigest(data);
      return { ...row, data, digest, alreadySaved: Boolean(statements.findSticker.get(library, digest)) };
    },
    saveAppSticker(conversationType, conversationId, messageId, attachmentId, label) {
      const row = this.bridgeImage(conversationType, conversationId, messageId, attachmentId);
      if (!row) return null;
      return transaction(() => saveSticker(appLibrary(conversationType, conversationId), attachmentId, row.digest, label));
    },
    listWhaleStickers(accountId, job = null, privateOnly = false) {
      const libraries = job ? [{ name: '', library: whaleLibrary(job.whaleId, job.membershipId) }] : whaleStickerLibraries(accountId, privateOnly);
      return libraries.flatMap(({ name, library }) => statements.appStickerList.all(library).map(row => ({
        ...row, scope: name, url: `/api/attachments/whale-stickers/${row.id}`,
      }))).sort((a, b) => b.id - a.id);
    },
    saveWhaleSticker(job, conversationType, conversationId, messageId, attachmentId, label) {
      if (!community.joinedContext(job) || messageId <= (job.since ?? 0)) return null;
      const row = statements.appImageForBridge.get(attachmentId, messageId, conversationType, conversationId);
      if (!row) return null;
      const data = row.data ?? media.imageBytes(row.assetId);
      if (!data || data.length > imageLimit) return null;
      return transaction(() => saveSticker(whaleLibrary(job.whaleId, job.membershipId), attachmentId,
        row.digest ?? imageDigest(data), label));
    },
    whaleStickerForReply(job, id) {
      if (!community.joinedContext(job)) return null;
      const row = loadWhaleSticker(whaleLibrary(job.whaleId, job.membershipId), id);
      if (!row || (!row.data && !row.assetId)) return null;
      return { ...row, kind: 'image', digest: row.digest ?? imageDigest(row.data ?? media.imageBytes(row.assetId)) };
    },
    whaleStickerPreview(accountId, id) {
      for (const { library } of whaleStickerLibraries(accountId)) {
        const row = loadWhaleSticker(library, id);
        if (row) return row;
      }
      return null;
    },
    manageWhaleSticker(accountId, id, label) {
      return transaction(() => whaleStickerLibraries(accountId).some(({ library }) =>
        (label === undefined ? statements.deleteSticker.run(library, id) : statements.labelSticker.run(label, library, id)).changes > 0));
    },
    importQqSticker(image, label) {
      return transaction(() => {
        const existing = statements.findImportedSticker.get(image.digest);
        if (existing) return { already: true };
        statements.insertImportedSticker.run(image.digest, image.mime, image.data, label);
        return { already: false };
      });
    },
    listAppStickers(conversationType, conversationId) {
      const local = statements.appStickerList.all(appLibrary(conversationType, conversationId));
      const imported = conversationType === 'private' ? statements.importedStickerList.all() : [];
      return [...local.map(row => ({ id: 'app-' + row.id, label: row.label })),
        ...imported.map(row => ({ id: 'qq-' + row.id, label: row.label }))];
    },
    appSticker(conversationType, conversationId, ref) {
      const id = Number(ref.split('-')[1]);
      if (!Number.isSafeInteger(id)) return null;
      const row = ref.startsWith('qq-')
        ? (conversationType === 'private' ? statements.importedStickerImage.get(id) : null)
        : statements.appStickerImage.get(appLibrary(conversationType, conversationId), id);
      if (!row) return null;
      const data = row.data ?? media.imageBytes(row.assetId);
      return data ? { kind: 'image', mime: row.mime, data, digest: row.digest } : null;
    },

    addSession(digest, accountId, expiresAt) {
      statements.expireSessions.run(Date.now());
      statements.insertSession.run(digest, 'v1', expiresAt, accountId);
    },
    sessionAccount(digest) {
      return accountView(statements.findSessionAccount.get(digest, Date.now()));
    },
    bindLegacySessions(accountId) {
      statements.bindLegacySessions.run(accountId);
    },
    removeSession(digest) {
      statements.removeSession.run(digest);
    },
    revokeAccountSessions(accountId) {
      statements.revokeAccountSessions.run(accountId);
    },
    addSubscription(digest, subscription) {
      if (statements.subscriptionCount.get(subscription.endpoint).total >= 12) return false;
      statements.upsertSubscription.run(
        subscription.endpoint, digest, subscription.keys.auth, subscription.keys.p256dh,
      );
      return true;
    },
    removeSubscription(digest, endpoint) {
      statements.removeSubscription.run(digest, endpoint);
    },
    pendingNotifications() {
      return statements.pending.all(Date.now());
    },
    acknowledgeNotification(job) {
      statements.delivered.run(job.messageId, job.endpoint);
    },
    expireSubscription(job) {
      if (!statements.expired.run(job.endpoint, job.auth, job.p256dh).changes) {
        statements.delivered.run(job.messageId, job.endpoint);
      }
    },
    postponeNotification(job, delay) {
      statements.defer.run(Date.now() + delay, job.messageId, job.endpoint);
    },

    createGroup(name, ownerId) {
      return transaction(() => {
        const cleanName = normalizeGroupName(name);
        const createdAt = isoNow();
        const { lastInsertRowid } = statements.insertGroup.run(cleanName, ownerId, createdAt);
        statements.insertGroupMember.run(lastInsertRowid, ownerId, 'owner', createdAt, 0);
        const row = statements.groupMember.get(lastInsertRowid, ownerId);
        return {
          id: row.id,
          name: row.name,
          memberRole: row.memberRole,
          joinedAt: row.joinedAt,
          joinMessageId: row.joinMessageId,
          isOwner: true,
        };
      });
    },
    groupForAccount(groupId, accountId) {
      const row = statements.groupMember.get(Number(groupId), accountId);
      if (!row) return null;
      return {
        id: row.id,
        name: row.name,
        memberRole: row.memberRole,
        joinedAt: row.joinedAt,
        joinMessageId: row.joinMessageId,
        isOwner: row.memberRole === 'owner',
      };
    },
    groupsForAccount(accountId) {
      return statements.groupsForAccount.all(accountId).map(row => ({
        id: row.id,
        name: row.name,
        memberRole: row.memberRole,
        joinedAt: row.joinedAt,
        lastMessageId: Number(row.lastMessageId || 0),
        memberCount: Number(row.memberCount),
        isOwner: row.memberRole === 'owner',
      }));
    },
    allGroups() {
      return statements.allGroups.all().map(row => ({
        id: row.id,
        name: row.name,
        lastMessageId: Number(row.lastMessageId || 0),
      }));
    },
    groupMembers(groupId, accountId) {
      const membership = statements.groupMember.get(Number(groupId), accountId);
      if (!membership) throw new AccessDenied();
      return statements.groupMembers.all(Number(groupId)).map(row => ({
        id: row.id,
        email: membership.memberRole === 'owner' || row.id === accountId ? row.email : undefined,
        displayName: row.displayName,
        memberRole: row.memberRole,
        joinedAt: row.joinedAt,
      }));
    },
    invite(groupId, inviter, email, ownerAccountId) {
      return transaction(() => {
        const group = statements.groupMember.get(Number(groupId), ownerAccountId);
        if (!group || group.memberRole !== 'owner') throw new AccessDenied();
        const normalizedEmail = String(email || '').normalize('NFKC').trim().toLowerCase();
        if (!normalizedEmail || normalizedEmail.length > 254) throw new Error('invalid_email');
        const existing = statements.pendingInvitationForGroupEmail.get(Number(groupId), normalizedEmail);
        if (existing) return { id: existing.id, alreadyPending: true };
        const { lastInsertRowid } = statements.insertInvitation.run(
          Number(groupId), normalizedEmail, inviter.id, isoNow(),
        );
        return { id: Number(lastInsertRowid), alreadyPending: false };
      });
    },
    invitationsForEmail(email) {
      return statements.invitationsForEmail.all(email).map(row => ({ ...row }));
    },
    respondInvitation(invitationId, accountId, accept) {
      return transaction(() => {
        const account = statements.accountById.get(accountId);
        if (!account) throw new AccessDenied();
        const invitation = statements.invitationByIdForEmail.get(invitationId, account.email);
        if (!invitation) throw new Error('invitation_missing');
        const status = accept ? 'accepted' : 'declined';
        const changed = statements.respondInvitation.run(status, isoNow(), invitationId, account.email);
        if (!changed.changes) throw new Error('invitation_missing');
        if (accept) {
          const joinMessageId = statements.highWaterGroup.get(String(invitation.groupId)).id;
          statements.insertGroupMember.run(
            invitation.groupId, accountId, 'member', isoNow(), joinMessageId,
          );
        }
        return { groupId: invitation.groupId, accepted: accept };
      });
    },
    removeGroupMember(groupId, ownerAccountId, memberAccountId) {
      return transaction(() => {
        const group = statements.groupMember.get(Number(groupId), ownerAccountId);
        if (!group || group.memberRole !== 'owner' || memberAccountId === ownerAccountId) throw new AccessDenied();
        community.removeOwnerWhales(groupId, memberAccountId);
        return statements.removeGroupMember.run(Number(groupId), Number(memberAccountId)).changes > 0;
      });
    },
    revokeInvitation(groupId, inviterId, invitationId) {
      const invitation = statements.invitationById.get(Number(invitationId));
      if (!invitation || Number(invitation.groupId) !== Number(groupId)
          || Number(invitation.invitedBy) !== Number(inviterId)) {
        return false;
      }
      return statements.revokeInvitation.run(isoNow(), Number(invitationId)).changes > 0;
    },
    close() {
      db.close();
    },
  };
}
