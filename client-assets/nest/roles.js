// Only the selected character travels with the room. Private alternatives stay on this device.
function roleId(theme) {
  return theme?.actions ? theme.role : 'default';
}
function rolePart(theme) {
  const {actions,role,size,outfits}=theme;
  return {actions,role,size,outfits};
}
function withRole(theme,part) {
  const next=validThemeWithType({...theme,...rolePart(part)});
  delete next.type;
  return next;
}
function createRoleShelf(scope,notify) {
  const roles=new Map([['default',{}]]);
  const labels=new Map([['default','大肥鱼']]);
  let db,loading;
  function connect() {
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open('whale-nest-roles',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('characters');
      req.onerror=req.onblocked=reject;
      req.onsuccess=()=>resolve(req.result);
    });
  }
  function readAll() {
    return new Promise((resolve,reject)=>{
      const store=db.transaction('characters').objectStore('characters');
      const req=store.getAll(IDBKeyRange.bound([scope],[scope,[]]));
      req.onsuccess=()=>resolve(req.result);
      req.onerror=reject;
    });
  }
  async function load() {
    try {
      const fox=combineBundle(await readBundleZip(bundleBytes('@acorn-character.zip@')),
        await readBundleZip(bundleBytes('@acorn-outfit.zip@')));
      const moon=validThemeWithType(upgradedTheme(JSON.parse(bundleString.decode(bundleBytes('@moonlit-nest.json@')))));
      for(const [model,label] of [[fox,'小狐狸'],[moon,'小紫鲸']]) {
        roles.set(model.role,rolePart(model));
        labels.set(model.role,label);
      }
    } catch {notify('部分内置角色读取失败，请重新打开小窝');}
    if(!scope)return;
    try {
      db=await connect();
      for(const part of await readAll()) {
        try {
          const model=withRole(upgradedTheme(null),part);
          roles.set(roleId(model),rolePart(model));
        } catch { /* A corrupt local card must not block the rest of the shelf. */ }
      }
    } catch {notify('无法读取本机角色库，本次切换仍可使用');}
  }
  function commit(changes) {
    for(const [key,part] of changes)roles.set(key,part);
    if(!scope || !changes.size)return;
    const warn=()=>notify('当前外观已同步，但本机角色库未保存，请检查存储空间');
    try {
      const tx=db.transaction('characters','readwrite');
      tx.onabort=warn;
      for(const [key,part] of changes)tx.objectStore('characters').put(part,[scope,key]);
    } catch {warn();}
  }
  function draw(parent,models,current,select,quick=false) {
    parent.replaceChildren();
    for(const [key,part] of models) {
      const label=labels.get(key)||key;
      const card=document.createElement('button');
      card.className='roleCard';
      card.setAttribute('aria-pressed',String(key===current));
      card.setAttribute('aria-label',(quick?'切换到':'选择')+label);
      card.title=label===key || key==='default'?label:label+' · '+key;
      const src=part.actions?.stand?.[0]?.image;
      const icon=document.createElement(src?'img':'span');
      if(src){icon.alt='';icon.src=src;}
      else icon.className='sprite';
      const name=document.createElement('span');
      name.textContent=label;
      card.append(icon,name);
      card.onclick=()=>select(key);
      parent.append(card);
    }
    const active=parent.querySelector('[aria-pressed=true]');
    if(active) {
      // Keep the selection visible without scrolling the frame editor or the whole WebView.
      const rect=active.getBoundingClientRect(),box=parent.getBoundingClientRect();
      if(rect.right>box.right)parent.scrollLeft+=rect.right-box.right;
      if(rect.left<box.left)parent.scrollLeft+=rect.left-box.left;
      if(rect.bottom>box.bottom)parent.scrollTop+=rect.bottom-box.bottom;
      if(rect.top<box.top)parent.scrollTop+=rect.top-box.top;
    }
  }
  return {roles,draw,commit,ready:()=>loading??=load()};
}
