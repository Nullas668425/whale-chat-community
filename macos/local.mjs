// The menu app owns this child process. Its working directory is private to the user.
// Never source .env as shell commands or allow it to change the Node runtime.
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, statSync, cpSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { setup } from '../server/setup.mjs';
import { createChatServer, loadConfig } from '../server/index.mjs';

export async function launch(root, version, hooks = {}) {
  const envFile = join(root, '.env');
  const data = join(root, 'data');
  const db = join(data, 'whale-chat.sqlite');
  const marker = join(root, 'instance.json');
  const saved = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : null;
  if ((saved || existsSync(data)) && (!existsSync(envFile) || !existsSync(db) || !statSync(db).size)) {
    throw Error('本地数据或配套配置缺失，请从同一份备份恢复。');
  }
  setup(root);
  const env = parseEnv(readFileSync(envFile,'utf8'));
  const config = loadConfig({...env, WHALE_PUBLIC_BIND:'127.0.0.1', WHALE_DATA_DIR:data});
  const keyId = createHash('sha256').update(config.modelKey).digest('hex');
  if (saved && saved.keyId !== keyId) throw Error('模型密钥与原实例不符，请恢复配套配置。');

  // Fail before opening SQLite if an unrelated instance is already listening.
  const probe = createServer();
  await new Promise((ok, fail) => probe.once('error',fail).listen(config.publicPort, config.publicBind, ok));
  try {
    if (existsSync(db) && (!saved || saved.version !== version)) {
      const backup = join(root,'backups',String(Date.now()));
      mkdirSync(backup, {recursive:true, mode:0o700});
      cpSync(data, join(backup,'data'), {recursive:true});
      cpSync(envFile, join(backup,'.env'));
      if (saved) cpSync(marker, join(backup,'instance.json'));
      const copy = new DatabaseSync(join(backup,'data','whale-chat.sqlite'), {readOnly:true});
      try {
        if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('升级前备份未通过检查。');
      } finally { copy.close(); }
    }
  } finally { await new Promise(ok => probe.close(ok)); }
  mkdirSync(data, {recursive:true, mode:0o700});
  const app = createChatServer(config, hooks);
  try {
    await app.start();
    writeFileSync(marker+'.new', JSON.stringify({version,keyId}),{mode:0o600});
    renameSync(marker+'.new',marker);
    return {app, config};
  } catch(error) { await app.close(); throw error; }
}

async function main() {
  process.umask(0o077);
  const parent = process.ppid;
  const root = process.cwd();
  const ready = join(root,'ready.json');
  let running, closing;
  function stop() {
    if (!closing) closing = (async () => {
      rmSync(ready,{force:true});
      await running?.close();
      process.exit(0);
    })();
  }
  const {app,config} = await launch(root, process.argv[2] || 'dev');
  running = app;
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  setInterval(()=>{ if (parent !== process.ppid) void stop(); }, 1200).unref();
  writeFileSync(ready+'.new', JSON.stringify({origin:config.origin, pid:process.pid}),{mode:0o600});
  renameSync(ready+'.new',ready);
}
// macOS maps /var to /private/var. Node resolves the script URL before loading it.
if (process.argv[1] && existsSync(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url) {
  main().catch(err=>{
    console.error(err.code==='EADDRINUSE' ? '端口已被占用，请检查其他服务。' :
      /^本地数据|^模型密钥|^升级前/.test(err.message) ? err.message : '启动失败，请检查配置和数据目录。');
    process.exit(1);
  });
}
