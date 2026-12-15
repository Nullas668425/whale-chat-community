// ZIP entries stay in memory. Only a manifest and local PNG/JPEG files can become room data.
const bundleText = new TextEncoder();
const bundleString = new TextDecoder('utf-8', { fatal: true });
function bundleBase64(bytes) {
  let s = '';
  for (let i=0; i<bytes.length; i+=16384) s += String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(s);
}
function bundleBytes(url) {
  const s = atob(url.slice(url.indexOf(',')+1));
  const bytes = new Uint8Array(s.length);
  for (let i=0;i<s.length;i++) bytes[i]=s.charCodeAt(i);
  return bytes;
}
function bundleCRC(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i=0;i<8;i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}
function bundleArchive(files) {
  const parts = [], directory = [];
  let offset = 0;
  for (const [path, data] of files) {
    const filename = bundleText.encode(path);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0,0x04034b50,true);
    local.setUint16(4,20,true);
    local.setUint16(6,2048,true);
    local.setUint16(12,33,true);
    local.setUint32(14,bundleCRC(data),true);
    local.setUint32(18,data.length,true);
    local.setUint32(22,data.length,true);
    local.setUint16(26,filename.length,true);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0,0x02014b50,true);
    entry.setUint16(4,20,true);
    new Uint8Array(entry.buffer).set(new Uint8Array(local.buffer,4),6);
    entry.setUint32(42,offset,true);
    directory.push(entry.buffer,filename);
    parts.push(local.buffer,filename,data);
    offset += 30 + filename.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,files.size,true);
  end.setUint16(10,files.size,true);
  end.setUint32(12,new Blob(directory).size,true);
  end.setUint32(16,offset,true);
  return new Blob([...parts,...directory,end.buffer],{type:'application/zip'});
}
async function readBundleZip(bytes) {
  const input = new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const u16 = p => input.getUint16(p,true), u32 = p => input.getUint32(p,true);
  const bad = () => { throw Error('ZIP 损坏、加密或格式不支持'); };
  let e = bytes.length-22;
  while(e>=Math.max(0,bytes.length-65557) && u32(e)!==0x06054b50) e--;
  if (e<0 || u32(e)!==0x06054b50 || e+22+u16(e+20)!==bytes.length || u16(e+10)>1600) bad();
  let cursor = u32(e+16), total = 0;
  const entries = new Map();
  for (let n=0;n<u16(e+10);n++) {
    if (u32(cursor)!==0x02014b50 || u16(cursor+8)&1) bad();
    const method=u16(cursor+10), checksum=u32(cursor+16), length=u32(cursor+20), size=u32(cursor+24);
    const local=u32(cursor+42), start=local+30+u16(local+26)+u16(local+28);
    if (u32(local)!==0x04034b50 || ![0,8].includes(method) || start+length>u32(e+16)) bad();
    const name=bundleString.decode(bytes.subarray(cursor+46,cursor+46+u16(cursor+28)));
    cursor+=46+u16(cursor+28)+u16(cursor+30)+u16(cursor+32);
    if (name.startsWith('/') || /[:\\\x00]/.test(name) || name.split('/').includes('..') || entries.has(name)) bad();
    if ((total+=size)>8000000) throw Error('ZIP 解压后超过 8 MB');
    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;
    entries.set(name,{start,length,size,method,checksum});
  }
  async function read(name) {
    if (!entries.has(name)) throw Error('压缩包中找不到 '+name.slice(0,80));
    const {start,length,size,method,checksum}=entries.get(name);
    let result=bytes.subarray(start,start+length);
    if (method===8) {
      const reader=new Blob([result]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      result=new Uint8Array(size);
      let pos=0;
      for (;;) {
        const {value,done}=await reader.read();
        if(done) break;
        if (pos+value.length>size) {await reader.cancel();bad();}
        result.set(value,pos);
        pos+=value.length;
      }
      if (pos!==size) bad();
    }
    if (result.length!==size || bundleCRC(result)!==checksum) bad();
    return result;
  }
  const manifests=[...entries.keys()].filter(f=>/(^|\/)manifest\.json$/i.test(f));
  if (manifests.length!==1) throw Error('ZIP 里需要一份 manifest.json');
  const root=manifests[0].slice(0,-13);
  const doc=JSON.parse(bundleString.decode(await read(manifests[0])));
  const images=new Map();
  for (const key of [...entries.keys()]) {
    if (!key.startsWith(root) || !/\.(png|jpe?g)$/i.test(key)) continue;
    const data=await read(key);
    images.set(key.slice(root.length),'data:image/'+(/png$/i.test(key)?'png':'jpeg')+';base64,'+bundleBase64(data));
  }
  return validThemeWithType(doc, value => images.get(value));
}
function validThemeWithType(doc, resolve=value=>value) {
  let total=0;
  // Standalone outfits name their target. Check it against the actual role when merging.
  const suit = doc.type==='outfit' && doc.outfits?.length===1 ? doc.outfits[0] : null;
  const theme=validTheme(suit ? {...doc,role:undefined,actions:undefined,outfits:[{...suit,target:'default'}]} : doc,(value,max)=>{
    const url=resolve(value);
    if (typeof url!=='string' || url.length>max || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(url))
      throw Error('图片缺失、过大或格式错误，请使用 PNG / JPG');
    if ((total+=url.length)>nestPackLimit) throw Error('素材合计超过 6 MB，请缩小图片');
    return url;
  });
  if (bundleText.encode(JSON.stringify(theme)).length>nestPackLimit) throw Error('素材合计超过 6 MB');
  if(suit) theme.outfits[0].target=suit.target;
  if(doc.type && !Object.hasOwn(bundleNames,doc.type)) throw Error('未知素材包类型');
  return {...theme,type:doc.type || 'theme'};
}
function upgradedTheme(old) {
  if (!old) return {version:2,name:'我的小窝'};
  if (old.version!==1) return structuredClone(old);
  return { version:2, name:old.name, actions:old.actions, role:old.name, size:100,
    background:old.background, furniture:old.furniture, skins:old.table?{table:{image:old.table}}:{} };
}
const bundleNames = {theme:'整套主题', character:'角色', outfit:'服装', furniture:'家具', room:'房间'};
function selectBundle(theme,type,index=0) {
  const out={version:2,name:theme.name,type};
  if (type==='theme') return {...theme,type};
  if (type==='character' && theme.actions) return {...out,role:theme.role,actions:theme.actions,size:theme.size};
  if (type==='outfit' && theme.outfits?.[index]) return {...out,outfits:[theme.outfits[index]]};
  if (type==='furniture' && Object.keys(theme.skins||{}).length) return {...out,skins:theme.skins};
  if (type==='room' && (theme.background || theme.furniture?.length))
    return {...out,background:theme.background,furniture:theme.furniture||[]};
  throw Error('还没有可用的'+(bundleNames[type]||'素材')+'，请先添加图片');
}
function combineBundle(current,input) {
  const type=input.type||'theme';
  const base=upgradedTheme(current);
  if (type==='theme') return validThemeWithType(upgradedTheme(input));
  const part=selectBundle(input,type);
  if (type==='character') {
    if (base.role!==part.role) base.outfits=[];
    Object.assign(base,{actions:part.actions,role:part.role,size:part.size});
  } else if (type==='outfit') {
    const item=part.outfits[0];
    base.outfits=(base.outfits||[]).filter(o=>o.name!==item.name).concat(item);
  } else if (type==='room') {
    base.background=part.background;
    base.furniture=part.furniture;
  } else base.skins={...base.skins,...part.skins};
  return validThemeWithType(base);
}
function exportBundle(theme,type,index) {
  const files=new Map();
  const doc=structuredClone(selectBundle(theme,type,index));
  const add=(url,path)=>{
    const name=path+(url.startsWith('data:image/png;')?'.png':'.jpg');
    files.set(name,bundleBytes(url));
    return name;
  };
  if(doc.background) doc.background=add(doc.background,'room/background');
  for (const [kind,skin] of Object.entries(doc.skins||{})) skin.image=add(skin.image,'furniture/'+kind);
  for (const [i,item] of (doc.furniture||[]).entries()) item.image=add(item.image,'decor/'+i);
  function saveFrames(actions,dir) {
    for(const [action,frames] of Object.entries(actions||{})) frames.forEach((f,i)=>{f.image=add(f.image,dir+'/'+action+'/'+(i+1));});
  }
  saveFrames(doc.actions,'character');
  (doc.outfits||[]).forEach((o,i)=>saveFrames(o.actions,'outfits/'+i));
  files.set('manifest.json',bundleText.encode(JSON.stringify(doc,null,2)));
  return bundleArchive(files);
}
