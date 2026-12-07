import nodemailer from 'nodemailer';

export function smtpSettings(env) {
  const url = String(env.WHALE_SMTP_URL || '').trim();
  const from = String(env.WHALE_MAIL_FROM || '').trim();
  if (!url && !from) return null;
  if (!url || !from) throw new Error('请同时配置 WHALE_SMTP_URL 和 WHALE_MAIL_FROM。');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('WHALE_SMTP_URL 不是有效的 SMTP 地址。'); }
  if (!['smtp:', 'smtps:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('WHALE_SMTP_URL 需要使用 smtp: 或 smtps: 地址。');
  }
  if (!/^[^\r\n<>]{1,160}\s*<[^<>\s]+@[^<>\s]+>$/u.test(from) && !/^[^\s<>@]+@[^\s<>@]+$/u.test(from)) {
    throw new Error('WHALE_MAIL_FROM 需要填写发件邮箱地址。');
  }
  return { url, from };
}

export function createSmtpMailer(settings, logger = console) {
  if (!settings) {
    return async () => {
      const error = new Error('smtp_not_configured');
      logger.warn?.('邮件验证码服务尚未配置，注册和找回密码暂不可用。');
      throw error;
    };
  }
  const transport = nodemailer.createTransport(settings.url);
  return async ({ type, email, code, expiresMinutes }) => {
    const registering = type === 'verification';
    const subject = registering ? '鲸鲸聊天注册验证码' : '鲸鲸聊天密码重置验证码';
    const action = registering ? '完成注册' : '重置密码';
    await transport.sendMail({
      from: settings.from,
      to: email,
      subject,
      text: `你的验证码是 ${code}。请在 ${expiresMinutes} 分钟内${action}。如果这不是你的操作，请忽略这封邮件。`,
      html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#173357;line-height:1.7">
        <h2 style="margin:0 0 16px">鲸鲸聊天</h2>
        <p>你的验证码是</p>
        <p style="font-size:32px;letter-spacing:8px;font-weight:700;margin:12px 0">${code}</p>
        <p>请在 ${expiresMinutes} 分钟内${action}。如果这不是你的操作，请忽略这封邮件。</p>
      </div>`,
      headers: {
        'Auto-Submitted': 'auto-generated',
        'X-Auto-Response-Suppress': 'All',
      },
    });
  };
}
