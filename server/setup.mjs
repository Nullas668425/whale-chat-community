import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function setup(directory) {
  const file = resolve(directory, '.env');
  if (existsSync(file)) return false;
  if (existsSync(resolve(directory, 'data/whale-chat.sqlite'))) {
    throw new Error('发现旧数据库，请先恢复与它配套的 server/.env 文件，避免丢失模型加密密钥。');
  }
  const secret = () => randomBytes(32).toString('hex');
  const content = [
    'WHALE_PUBLIC_BIND=127.0.0.1',
    'WHALE_PUBLIC_PORT=3210',
    'WHALE_PUBLIC_ORIGIN=http://127.0.0.1:3210',
    'WHALE_BEHIND_TLS_PROXY=false',
    'WHALE_LOGIN_TOKEN=' + secret(),
    'WHALE_MODEL_KEY=' + secret(),
    'WHALE_ALLOW_CUSTOM_MODEL_ENDPOINTS=false',
    '',
  ].join('\n');
  writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
  return true;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const created = setup(import.meta.dirname);
    console.log(created ? '已生成 server/.env。请在安全位置备份它。' : '沿用已有的 server/.env。');
    console.log('首次注册时，用文本编辑器打开 server/.env，复制 WHALE_LOGIN_TOKEN 等号右侧的值作为初始化密钥。');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
