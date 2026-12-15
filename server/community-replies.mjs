const actionMarker = /(?:^|\n)[\t ]*\[STICKER_ACTIONS\][\t ]*/iu;
const systemLine = /^\s*(?:发言者|身份|系统提示|提示词|候选图片|本会话收藏)\s*[：:][^\r\n]*(?:\r?\n|$)/u;
const stageDirection = /[（(](?:小小声|小声|轻声|压低声音|悄悄|认真地|凑近|看了看|歪头|眨眼|眨眨眼|拍尾巴|摇尾巴|挠头|托腮|捂嘴|笑着)[^（）()\r\n]{0,35}[）)]\s*/gu;

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function unwrapReply(text) {
  const wrapped = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/iu)?.[1] ?? text;
  if (!/^\{\s*"(?:发言者|身份|正文|候选图片|stickerId|sendId|saveId|tool_calls)"\s*:/u.test(wrapped)) return text;
  const value = parseJson(wrapped);
  if (typeof value?.正文 === 'string') return value.正文;
  const partial = /"正文"\s*:\s*("(?:[^"\\]|\\.)*")/su.exec(wrapped);
  return partial ? (parseJson(partial[1]) ?? '') : '';
}

export function plainWhaleReply(value, whaleName) {
  let text = value.trim().replace(/<(?:think|analysis)>[\s\S]*?(?:<\/(?:think|analysis)>|$)/giu, '').trim();
  for (let pass = 0; pass < 2 && text; pass++) {
    const marker = actionMarker.exec(text);
    if (marker) text = text.slice(0, marker.index).trim();
    text = unwrapReply(text).replace(stageDirection, '').trim();
    text = text.replace(/^\[群聊\s*·[^\]\r\n]{1,80}\]\s*/u, '');
    while (systemLine.test(text)) text = text.replace(systemLine, '').trimStart();
    if (whaleName && text.startsWith(whaleName)) text = text.slice(whaleName.length).match(/^\s*[：:]\s*([\s\S]*)$/u)?.[1] ?? text;
  }
  return text === '[SILENT]' ? '' : text.trim();
}

export function stickerIntent(value) {
  const text = value.trim().replace(/^[\s>]*[>]{2}\d+\s*/u, '').replace(/^@\d+\s*/u, '');
  if (!text || /(?:别|不要|不用|无需)\s*(?:帮我|给我|再)?\s*(?:收藏|存|收下|发)/u.test(text)
      || /(?:收藏|收好|发出|发给我)了(?:吗|么|没|没有)/u.test(text)) return null;
  const request = /^(?:(?:麻烦|能不能|可以|请|帮我|你|把|给我|再|先|现在|顺手|赶紧)\s*)*/u.exec(text)[0];
  const remaining = text.slice(request.length);
  if (/^(?:发|贴|用).{0,22}(?:表情包|表情|收藏的|之前收的|刚才(?:的|那张)|刚收的)/u.test(remaining)
      || /^(?:收藏的|刚(?:才)?(?:收藏|收的)|这个表情包|刚才的图).{0,15}(?:发出来|发给我|贴出来)/u.test(remaining)) return 'send';
  if (/^(?:收藏|收下|存下|存起来|加到收藏)/u.test(remaining)
      || /^(?:这张|这个|那张|那个|刚才的?(?:图片|图|表情)?|上面那张).{0,14}(?:收藏|存起来|当表情包)/u.test(remaining)) return 'save';
  return null;
}

export function stickerPlan(response, name) {
  const text = response.text ?? '';
  const marker = actionMarker.exec(text);
  const trailing = marker && parseJson(text.slice(marker.index + marker[0].length).trim().replace(/```\s*$/u, ''));
  const plan = { text: plainWhaleReply(text, name), saveId: trailing?.saveId, label: trailing?.label, sendId: trailing?.sendId };
  for (const call of Array.isArray(response.toolCalls) ? response.toolCalls.slice(0, 4) : []) {
    const args = typeof call?.function?.arguments === 'string' && call.function.arguments.length <= 2048
      ? parseJson(call.function.arguments) : null;
    if (call?.type !== 'function' || !args) continue;
    if (call.function.name === 'save_sticker' && Number.isSafeInteger(args.imageId)) {
      plan.saveId = args.imageId;
      plan.label = args.label;
    }
    if (call.function.name === 'send_sticker' && Number.isSafeInteger(args.stickerId)) plan.sendId = args.stickerId;
  }
  return plan;
}

export function truthfulStickerReply(text, saved, sent) {
  const saveClaim = /(?:已经|刚刚|这就|马上|现在|我来|我先|我给你).{0,12}(?:收藏|收好|存好|存起来|放[进入].{0,12}收藏)|(?:收藏|收好|存好).{0,3}(?:了[！!。\s]|啦|喽|咯)|放进.{0,10}收藏夹/u;
  const sendClaim = /(?:已经|刚刚|这就|马上|现在).{0,15}(?:发出|发给你|发.{0,10}表情)|(?:发出去|发给你|发出).{0,3}(?:了[！!。\s]|啦|喽|咯)/u;
  return (text.match(/[^。！？!?\n]+[。！？!?]*|\n+/gu) ?? [])
    .filter(sentence => (saved || !saveClaim.test(sentence)) && (sent || !sendClaim.test(sentence))).join('').trim();
}
