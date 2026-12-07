import { createHash } from 'node:crypto';

const headerLength = 44;
const sampleRate = 16_000;
const blockAlign = 2;
const bytesPerSecond = sampleRate * blockAlign;
const maxBytes = headerLength + 60 * bytesPerSecond;

export function decodeAppVoice(value) {
  const encoded = value?.data;
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(maxBytes / 3) * 4) return null;
  const data = Buffer.from(encoded, 'base64');
  if (data.length < headerLength || data.length > maxBytes || encoded !== data.toString('base64')) return null;
  const pcmLength = data.length - headerLength;
  if (pcmLength < bytesPerSecond / 2 || pcmLength % blockAlign !== 0
      || data.toString('latin1', 0, 4) !== 'RIFF' || data.readUInt32LE(4) !== data.length - 8
      || data.toString('latin1', 8, 16) !== 'WAVEfmt ' || data.readUInt32LE(16) !== 16
      || data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 1
      || data.readUInt32LE(24) !== sampleRate || data.readUInt32LE(28) !== bytesPerSecond
      || data.readUInt16LE(32) !== blockAlign || data.readUInt16LE(34) !== 16
      || data.toString('latin1', 36, 40) !== 'data' || data.readUInt32LE(40) !== pcmLength) return null;
  return {
    kind: 'audio',
    mime: 'audio/wav',
    data,
    digest: createHash('sha256').update(data).digest('hex'),
    durationMs: Math.round(pcmLength * 1000 / bytesPerSecond),
  };
}

export function describeInboxVoice(message) {
  if (!message.attachments.some(attachment => attachment.kind === 'audio' && attachment.status === 'available')) {
    return message;
  }
  // The existing bridge uses text to dispatch messages and cannot listen to audio.
  const note = '【App 语音消息：音频未提供给模型】';
  return { ...message, text: message.text ? message.text + '\n' + note : note };
}
