export function modelEndpoint(value) {
  const endpoint = new URL(value);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search
      || endpoint.hash || !endpoint.pathname.endsWith('/chat/completions')) throw new Error('invalid_endpoint');
  return endpoint.href;
}

export async function completeModel(connection, messages, signal) {
  const response = await fetch(connection.endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    headers: { Authorization: `Bearer ${connection.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: connection.model, messages, max_tokens: 384 }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('provider_error');
  }
  let length = 0;
  const chunks = [];
  for await (const bytes of response.body) {
    length += bytes.byteLength;
    if (length > 262_144) throw new Error('provider_response_too_large');
    chunks.push(bytes);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const text = data.choices?.[0]?.message?.content;
  if (typeof text !== 'string') throw new Error('provider_response_invalid');
  return [...text.trim()].slice(0, 1800).join('');
}

export function createModelWorker(store, approvedEndpoints, complete = completeModel) {
  const community = store.community;
  const abort = new AbortController();
  const running = new Set();
  let timer;
  let warmupAt = 0;
  async function reply(job) {
    let status = 'failed';
    try {
      if (!community.joinedContext(job)) { status = 'revoked'; return; }
      const connection = community.model(job.ownerId, true);
      if (!connection || !approvedEndpoints.has(connection.endpoint)) return;
      const conversationType = job.groupId === null ? 'private' : 'group';
      const conversationId = job.groupId === null ? `account:${job.ownerId}` : String(job.groupId);
      const details = store.listConversation({
        conversationType, conversationId, minimumId: job.since ?? 0, limit: 24,
        through: job.messageId ?? undefined,
      });
      const messages = [{
        role: 'system',
        content: `你是小鲸鱼「${job.name}」。你的角色设定：${job.persona}\n`
          + (job.groupId === null ? '这是你和主人之间的私聊。' : '这是公开群聊，只根据这个群的消息接话。')
          + (job.messageId === null ? '这是闲时主动接话机会。有具体想说的话才开口，否则只回复 [SILENT]。' : ''),
      }, ...details.messages.map(message => ({
        role: message.whaleId === job.whaleId ? 'assistant' : 'user',
        content: `${message.speakerName || '群友'}：${message.text.slice(0, 2500)}${message.attachments.length ? ' [附件]' : ''}`,
      }))];
      const text = await complete(connection, messages, abort.signal);
      if (!community.joinedContext(job)) { status = 'revoked'; return; }
      if (abort.signal.aborted) { status = 'interrupted'; return; }
      if (!text || text === '[SILENT]') { status = 'silent'; return; }
      store.addMessage({
        conversationType, conversationId, role: 'assistant', text,
        clientId: `community-job:${job.id}`, speakerName: job.name, whaleId: job.whaleId, notify: true,
      });
      status = 'done';
    } catch {
      if (abort.signal.aborted) status = 'interrupted';
    } finally {
      community.finish(job.id, status);
    }
  }
  function tick() {
    if (abort.signal.aborted) return;
    if (Date.now() - warmupAt >= 30_000) {
      community.queueWarmup();
      warmupAt = Date.now();
    }
    while (running.size < 4) {
      const job = community.takeJob();
      if (!job) break;
      const operation = reply(job).finally(() => running.delete(operation));
      running.add(operation);
    }
  }
  return {
    start() {
      community.resetInterrupted();
      timer = setInterval(tick, 350);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      abort.abort();
      await Promise.allSettled(running);
    },
    async test(connection) {
      return complete(connection, [{ role: 'user', content: '请简短回复：连接成功。' }], abort.signal);
    },
  };
}
