// Shared by the WebView editor and the API. Rebuild a data-only document, never execute pack content.
export const nestActions = {
  stand: '站立', blink: '眨眼', walk: '走路', sit: '坐下', sleep: '睡觉', happy: '开心',
  shy: '害羞', sad: '难过', eat: '站着吃', sitEat: '坐着吃', carry: '端饭', reach: '取放饭碗',
  drink: '喝水', read: '看书', write: '写字', water: '浇水', play: '玩耍', light: '开关灯', dress: '换装', poke: '摸头',
};
export const nestKinds = ['bed','wardrobe','rug','chair','table','plant','cup','book','lamp','bowl'];
export const nestPackLimit = 6_000_000;
export function validTheme(source, checkImage) {
  const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
  const record = o => !!o && typeof o === 'object' && !Array.isArray(o);
  const name = value => {
    requireValue(typeof value === 'string' && value.trim() && [...value].length <= 48 && !/[\x00-\x1f]/u.test(value), '名称需要 1 到 48 个字符');
    return value.trim();
  };
  function number(value, min, max, fallback) {
    if (value === undefined && fallback !== undefined) return fallback;
    requireValue(Number.isFinite(value) && value >= min && value <= max, '位置或尺寸超出范围');
    return value;
  }
  const offset = obj => ({ x: number(obj.x,-100,100,0), y: number(obj.y,-100,100,0) });
  const picture = value => checkImage(value, 700000);
  function actions(input) {
    requireValue(record(input) && input.stand, '角色和服装至少需要一张站立图');
    const result = {};
    for (const [key, frames] of Object.entries(input)) {
      requireValue(Object.hasOwn(nestActions,key) && Array.isArray(frames) && frames.length && frames.length <= 8, '动作名称无效或超过 8 帧');
      result[key] = frames.map(f => {
        requireValue(record(f) && Number.isInteger(f.ms), '需要整数帧时长');
        return { image: picture(f.image), ms: number(f.ms,80,5000), ...offset(f),
          ...(key==='water' ? {spoutX:number(f.spoutX,0,100,6),spoutY:number(f.spoutY,0,100,57)} : {}) };
      });
    }
    return result;
  }
  requireValue(record(source) && source.version === 2, '需要第 2 版素材包');
  const out = { version: 2, name: name(source.name) };
  if (source.background) out.background = checkImage(source.background, 2000000);
  if (source.actions) {
    out.role = name(source.role);
    requireValue(out.role !== 'default', '请给自定义角色填写其他标识');
    out.size = number(source.size,50,150,100);
    out.actions = actions(source.actions);
  }
  if (source.outfits !== undefined) {
    requireValue(Array.isArray(source.outfits) && source.outfits.length <= 8, '最多添加 8 套服装');
    const names = new Set();
    out.outfits = source.outfits.map(item => {
      requireValue(record(item) && item.target === (out.role || 'default'), '这套服装与当前角色不匹配');
      const label = name(item.name);
      requireValue(!names.has(label), '服装名重复');
      names.add(label);
      return { target: item.target, name: label, actions: actions(item.actions) };
    });
  }
  if (source.skins !== undefined) {
    requireValue(record(source.skins), '家具格式有误');
    out.skins = {};
    for (const [kind, obj] of Object.entries(source.skins)) {
      requireValue(nestKinds.includes(kind) && record(obj), '不支持该家具类型');
      out.skins[kind] = { image: picture(obj.image), scale: number(obj.scale,40,240,100), ...offset(obj),
        anchorX: number(obj.anchorX,-100,100,0), anchorY: number(obj.anchorY,-100,100,0) };
    }
  }
  if (source.furniture !== undefined) {
    requireValue(Array.isArray(source.furniture) && source.furniture.length <= 12, '装饰最多 12 件');
    out.furniture = source.furniture.map(item => {
      requireValue(record(item), '装饰格式错误');
      return { image: picture(item.image), x: number(item.x,0,100), y: number(item.y,0,100), width: number(item.width,1,100) };
    });
  }
  return out;
}
