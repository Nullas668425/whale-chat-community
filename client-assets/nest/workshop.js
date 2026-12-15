// Local draft. This editor never issues room actions or modifies a user's profile.
function createWorkshop({send,types,getTheme,canEdit,update,scope,notify}) {
  const dialog=document.createElement('dialog');
  dialog.id='workshop';
  dialog.innerHTML=`
    <header><strong>素材工坊</strong><span id="kitBytes"></span>
      <button id="kitImport">导入素材包</button><button id="kitExport">导出 ZIP</button></header>
    <section>
      <div class="kitStage"><div id="kitScene"></div><div id="kitModes"></div></div>
      <aside><nav></nav><div id="kitFields"></div></aside>
    </section>
    <footer><span id="kitStatus" role="status"></span><button id="kitCancel">取消</button>
      <button id="kitSave" class="accent">应用并同步</button></footer>`;
  document.body.append(dialog);
  const el=id=>dialog.querySelector('#'+id);
  const port=document.getElementById('port');
  const panel=el('kitFields');
  const tabs={theme:'主题',character:'角色',outfit:'服装',furniture:'家具',room:'房间'};
  let value, tab, action, kind, suit, decor, busy, pending, started, reset, selectedFrame, previewSuit, paused;
  const rail=document.getElementById('roleRail');
  const shelf=createRoleShelf(scope,notify);
  rail.addEventListener('wheel',event=>{
    if(rail.scrollWidth>rail.clientWidth && !event.deltaX) {
      rail.scrollLeft+=event.deltaY;
      event.preventDefault();
    }
  },{passive:false});
  let changes,quick=false;
  function remember(theme) {
    const part=structuredClone(rolePart(theme));
    changes.set(roleId(theme),part);
  }
  async function refreshRoles(force=false) {
    if(!canEdit()){rail.hidden=true;return;}
    if(!force && !rail.hidden)return;
    await shelf.ready();
    if(!canEdit())return;
    const active=upgradedTheme(getTheme());
    shelf.roles.set(roleId(active),rolePart(active));
    rail.hidden=false;
    shelf.draw(rail,shelf.roles,roleId(active),quickSwitch,true);
  }
  function quickSwitch(key) {
    if(quick || dialog.open || !canEdit())return;
    const active=upgradedTheme(getTheme());
    if(key===roleId(active))return;
    try {
      pending=withRole(active,shelf.roles.get(key));
      changes=new Map();
      remember(active);
      quick=rail.inert=true;
      rail.setAttribute('aria-busy','true');
      send({type:'saveTheme',pack:pending});
    } catch(error) {
      if(quick)finish({error:error.message});
      else notify(error.message);
    }
  }
  function chooseRole(key) {
    if(busy || key===roleId(value))return;
    try {
      const next=withRole(value,changes.get(key)||shelf.roles.get(key));
      remember(validThemeWithType(value));
      value=next;suit=0;reset=false;
      switchTab('character');
      note('点「应用并同步」保存到本机角色库，当前外观会同步到账号。');
    } catch(error){note(error.message,true);}
  }
  function rolePicker() {
    const models=new Map([...shelf.roles,...changes]);
    if(value.actions?.stand?.length && value.role?.trim())models.set(value.role,rolePart(value));
    const header=control(panel,'div','我的角色','roleTitle');
    control(header,'span',models.size+' 个');
    const list=control(panel,'div',undefined,'roleList');
    list.setAttribute('role','group');
    list.setAttribute('aria-label','我的角色');
    shelf.draw(list,models,roleId(value),chooseRole);
  }
  function note(text,error=false) {
    el('kitStatus').textContent=text;
    el('kitStatus').classList.toggle('bad',error);
  }
  function control(parent,tag,text,cls='') {
    const node=document.createElement(tag);
    if (text!==undefined) node.textContent=text;
    if(cls) node.className=cls;
    parent.append(node);
    return node;
  }
  function button(parent,label,fn,cls) {
    const btn=control(parent,'button',label,cls);
    btn.onclick=()=>{if(!busy) fn();};
    return btn;
  }
  function row(parent=panel) {return control(parent,'div',undefined,'kitLine');}
  function hint(text) {control(panel,'p',text);}
  function choose(parent,caption,options,current,fn) {
    const select=control(parent,'select');
    select.setAttribute('aria-label',caption);
    for(const [id,label] of Object.entries(options)) control(select,'option',label).value=id;
    select.value=current;
    select.onchange=()=>fn(select.value);
    return select;
  }
  function textField(caption,initial,fn) {
    const label=control(panel,'label',caption);
    const input=control(label,'input');
    input.type='text';input.value=initial;input.maxLength=48;
    input.oninput=()=>{fn(input.value);changed(false);};
  }
  function range(caption,obj,key,min,max,initial=0,unit='%') {
    const label=control(panel,'label',caption);
    const input=control(label,'input');
    input.type='range';input.min=min;input.max=max;input.value=obj[key]??initial;
    const readout=control(label,'output',input.value+unit);
    input.oninput=()=>{
      obj[key]=Number(input.value);readout.textContent=input.value+unit;
      changed(false);
    };
  }
  function pick(accept,fn,multiple=false) {
    const input=document.createElement('input');
    input.type='file';input.accept=accept;input.multiple=multiple;
    input.onchange=async()=>{
      if(!input.files.length || !dialog.open || busy) return;
      try {setBusy(true); await fn([...input.files]);}
      catch(err){note(err.message||'文件无法读取',true);}
      finally {setBusy(false);}
    };
    input.click();
  }
  function setBusy(next) {
    busy=next;
    for(const selector of ['header','aside','footer','#kitModes']) dialog.querySelector(selector).inert=next;
  }
  async function loadImage(file,bg=false) {
    if (file.size>12000000) throw Error('单张原图不能超过 12 MB');
    const bytes=new Uint8Array(await file.arrayBuffer());
    const png=bytes[0]===137 && bytes[1]===80;
    if (!png && !(bytes[0]===255 && bytes[1]===216)) throw Error('请选择 PNG 或 JPG');
    const format=png?'image/png':'image/jpeg';
    const url='data:'+format+';base64,'+bundleBase64(bytes);
    const img=new Image();img.src=url;await img.decode();
    const w=img.naturalWidth,h=img.naturalHeight;
    const limit=bg?2000000:700000;
    let scale=Math.min(1,(bg?1800:720)/Math.max(w,h));
    if (scale===1 && url.length<=limit) return url;
    const canvas=document.createElement('canvas');
    for (;scale*Math.max(w,h)>64;scale*=0.8) {
      canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
      canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
      const resized=canvas.toDataURL(format,0.9);
      if(resized.length<=limit) return resized;
    }
    throw Error('原图过大，请降低分辨率');
  }
  const pictures='image/png,image/jpeg';
  function changed(rebuild=true) {
    reset=false;
    note('应用后保留本机角色库，并同步当前外观。');
    if(rebuild) render();
    else update();
  }
  function switchTab(key) {
    panel.scrollTop=0;
    tab=key;paused=false;selectedFrame=0;
    action='stand';previewSuit=key==='outfit'?suit:-1;
    render();
  }
  function render() {
    el('kitExport').textContent='导出'+tabs[tab]+' ZIP';
    const nav=dialog.querySelector('nav');
    nav.replaceChildren();panel.replaceChildren();
    for(const [key,title] of Object.entries(tabs))
      button(nav,title,()=>switchTab(key),tab===key?'chosen':'');
    const size=bundleText.encode(JSON.stringify(value)).length;
    el('kitBytes').textContent=(size/1000000).toFixed(2)+' / 6 MB';
    const controls=el('kitModes');
    controls.replaceChildren();
    started=performance.now();
    if(tab==='theme') {
      textField('主题名称',value.name,v=>value.name=v);
      const stats=control(panel,'div',undefined,'kitStats');
      for(const [label,v] of [['角色',value.role||'默认角色'],['服装',(value.outfits?.length||0)+' 套自制'],
        ['互动家具',Object.keys(value.skins||{}).length+' 款'],['房间',value.background?'自定义背景':'默认背景']]) {
        const b=control(stats,'div',label);control(b,'strong',v);
      }
      hint('分包只替换对应部分，整套主题会覆盖当前外观。角色名字和性格仍在「养鱼设置」中修改。');
      button(panel,'预览恢复默认外观',()=>{
        try {remember(validThemeWithType(value));} catch { /* Discard incomplete edits on reset. */ }
        value=upgradedTheme(null);reset=true;suit=decor=0;action='stand';previewSuit=-1;
        note('应用后恢复默认素材，保留家具位置和生活状态。');render();
      });
    } else if(tab==='room') {
      hint('推荐 3∶2 的空房间背景。床、桌子等可互动的物件请在家具页单独添加。');
      const bar=row();
      button(bar,'选择背景图',()=>pick(pictures,async files=>{value.background=await loadImage(files[0],true);changed();}),'accent');
      if(value.background) button(bar,'恢复内置背景',()=>{delete value.background;changed();});
      hint('固定装饰可以添加墙画、地垫等，最多 12 件。');
      const items=value.furniture||[];
      const line=row();
      if(items.length) choose(line,'装饰',items.map((_,i)=>'装饰 '+(i+1)),decor,v=>{decor=+v;render();});
      if(items.length<12) button(line,'添加装饰',()=>pick(pictures,async files=>{
        const image=await loadImage(files[0]);
        (value.furniture??=[]).push({image,x:50,y:60,width:15}); decor=value.furniture.length-1;changed();
      }));
      if(items[decor]) {
        button(line,'移除',()=>{items.splice(decor,1);decor=0;changed();});
        range('横向位置',items[decor],'x',0,100);range('纵向位置',items[decor],'y',0,100);range('宽度',items[decor],'width',1,100);
      }
    } else if(tab==='furniture') {
      const bar=row();
      choose(bar,'家具类型',Object.fromEntries(nestKinds.map(key=>[key,types[key][2]+(value.skins?.[key]?' · 已换图':'')])),kind,v=>{kind=v;render();});
      button(bar,'更换图片',()=>pick(pictures,async files=>{
        const image=await loadImage(files[0]);(value.skins??={})[kind]={image,scale:100,x:0,y:0,anchorX:0,anchorY:0};changed();
      }),'accent');
      const item=value.skins?.[kind];
      hint('同类家具共用外观，保留原来的摆放和互动。装修中可以移动、转向或缩放。');
      if(item) {
        range('图片大小',item,'scale',40,240,100);range('图片左右',item,'x',-100,100);range('图片上下',item,'y',-100,100);
        if(['bed','chair','rug','plant','table'].includes(kind)) {
          hint(({plant:'调节水流落在花盆的位置。',table:'调节桌上全部小物的摆放基准。'})[kind] || '调节角色与家具接触的位置。');
          range('落点左右',item,'anchorX',-100,100);range('落点上下',item,'anchorY',-100,100);
        }
        button(panel,'恢复这类家具',()=>{delete value.skins[kind];changed();});
      }
      action=types[kind][3];
    } else {
      let model=value;
      if(tab==='character') {
        rolePicker();
        textField('角色标识',value.role||'',v=>{if(value.actions||!value.outfits?.length) {value.role=v;for(const o of value.outfits||[]) o.target=v;}});
        if(value.actions) range('角色大小',value,'size',50,150,100);
      } else {
        const bar=row(), items=value.outfits||[];
        if(items.length) choose(bar,'选择服装',items.map(o=>o.name),suit,v=>{suit=previewSuit=+v;action='stand';render();});
        if(items.length<8) button(bar,'新增服装',()=>{
          (value.outfits??=[]).push({name:'新服装 '+(items.length+1),target:value.role||'default',actions:{}});
          suit=previewSuit=value.outfits.length-1;action='stand';changed();
        });
        model=items[suit];
        if(model) {
          button(bar,'移除',()=>{items.splice(suit,1);suit=previewSuit=0;changed();});
          textField('服装名称',model.name,v=>model.name=v);
        }
        hint('适配角色 · '+(value.role||'默认角色')+'。服装使用穿好衣服的完整角色图，保存后可在衣柜切换。');
      }
      if(model) {
        control(panel,'div','动作帧','roleTitle');
        editFrames(model);
      }
    }
    if(tab!=='furniture') {
      choose(controls,'预览动作',nestActions,action,v=>{action=v;paused=false;selectedFrame=0;render();});
      if(value.outfits?.length && tab!=='outfit') choose(controls,'试穿',{'-1':'原装',...value.outfits.map(o=>o.name)},previewSuit,v=>{previewSuit=+v;update();});
    } else control(controls,'span','互动预览 · '+nestActions[action]);
    update();
  }
  function editFrames(model) {
    const bar=row(), frames=model.actions?.[action]||[];
    choose(bar,'编辑动作',nestActions,action,v=>{action=v;paused=false;selectedFrame=0;render();});
    button(bar,'添加动作帧',()=>pick(pictures,async files=>{
      if(files.length+frames.length>8) throw Error('每个动作最多 8 帧');
      const added=[];
      for (const file of files) added.push({image:await loadImage(file),ms:180,x:0,y:0});
      if(model===value && !value.actions) {
        if(value.outfits?.length) throw Error('请先导出并移除原角色服装，再添加新角色');
        value.role ||= '新角色';
      }
      (model.actions??={})[action]=frames.concat(added);
      selectedFrame=frames.length;paused=false;changed();
    },true),'accent');
    if (!frames.length) return hint('建议先添加站立图。可多选透明 PNG，每个动作最多 8 帧。缺少动作时将使用已有姿势。');
    const tiles=row();tiles.classList.add('frames');
    selectedFrame=Math.min(frames.length-1,selectedFrame);
    frames.forEach((frame,i)=>{
      const b=button(tiles,'',()=>{selectedFrame=i;paused=true;render();},selectedFrame===i?'chosen':'');
      b.setAttribute('aria-label','第 '+(i+1)+' 帧');
      const img=control(b,'img');img.src=frame.image;
    });
    const f=frames[selectedFrame];
    const line=row();
    button(line,paused?'播放':'定格',()=>{paused=!paused;render();});
    if(selectedFrame) button(line,'前移',()=>{
      frames.splice(selectedFrame,1);frames.splice(--selectedFrame,0,f);changed();
    });
    button(line,'删除该帧',()=>{
      frames.splice(selectedFrame,1);
      if(!frames.length)delete model.actions[action];
      selectedFrame=0;changed();
    });
    range('帧时长',f,'ms',80,5000,180,' ms');
    range('左右对齐',f,'x',-100,100); range('上下对齐',f,'y',-100,100);
    if(action==='water') {
      hint('请绘制朝左的壶嘴，调节水流起点。');
      range('壶嘴横向',f,'spoutX',0,100,6);range('壶嘴纵向',f,'spoutY',0,100,57);
    }
    hint('用定格调整落脚点。请将手、道具和衣服画在同一张图上。');
  }
  function close(next) {
    if(busy)return;
    document.body.insertBefore(port,document.getElementById('studioState'));
    port.inert=false;
    dialog.close();value=null;pending=null;changes=null;update(next);
    if(next!==undefined)refreshRoles(true);
  }
  async function open() {
    if(!canEdit()||dialog.open||quick)return;
    await shelf.ready();
    if(!canEdit()||dialog.open||quick)return;
    changes=new Map();
    value=upgradedTheme(getTheme());
    remember(value);suit=decor=0;kind='bed';reset=false;pending=null;
    el('kitScene').append(port);port.inert=true;
    dialog.showModal();setBusy(false);switchTab('theme');
    note('在「角色」页点头像试用，或导入 ZIP、旧版 JSON 和图片。');
  }
  function finish(data) {
    if(quick) {
      quick=rail.inert=false;
      rail.removeAttribute('aria-busy');
      if(data.saved) {
        remember(pending);
        update(pending,true);
        shelf.commit(changes);
        refreshRoles(true);
      } else notify(data.error||'切换失败，请稍后重试');
      changes=pending=null;
      return;
    }
    if(!dialog.open)return;
    setBusy(false);
    if(data.error){note(data.error,true);return;}
    if(data.exported){note('已导出 ZIP，可以分享或重新导入。');return;}
    if(data.saved){
      const next=pending;
      if(next)remember(next);
      const savedRoles=changes;
      close(next);
      shelf.commit(savedRoles);
    }
  }
  dialog.oncancel=e=>{e.preventDefault();close();};
  el('kitCancel').onclick=()=>close();
  el('kitImport').onclick=()=>pick('.zip,.json,application/zip,application/json',async ([file])=>{
    if(file.size>8000000)throw Error('导入文件超过 8 MB');
    const bytes=new Uint8Array(await file.arrayBuffer());
    const raw=bytes[0]===80 && bytes[1]===75 ? await readBundleZip(bytes) : JSON.parse(bundleString.decode(bytes));
    const type=raw.type||'theme';
    const previous=type==='character' && raw.role!==roleId(value) &&
      (changes.get(raw.role)||shelf.roles.get(raw.role));
    const combined=combineBundle(previous?{...value,role:raw.role,outfits:previous.outfits}:value,raw);
    // Require decodable images before showing a replacement. Content never becomes markup.
    let pixels=0;
    const urls=[];
    validTheme(combined,(url)=>{urls.push(url);return url;});
    for(const url of urls) {
      const img=new Image();img.src=url;
      try {await img.decode();} catch {throw Error('素材包中有无法读取的图片');}
      const area=img.naturalWidth*img.naturalHeight;
      pixels+=area;
      if (area>25000000 || Math.max(img.naturalWidth,img.naturalHeight)>8192 || pixels>36000000)
        throw Error('图片总分辨率过大，请缩小后重试');
    }
    if(!Object.hasOwn(bundleNames,type))throw Error('未知素材包类型');
    if(type==='character'||type==='theme') {
      try {remember(validThemeWithType(value));} catch { /* Import replaces unfinished frames. */ }
    }
    delete combined.type;
    value=combined;reset=false;decor=0;suit=Math.max(0,(value.outfits?.length||0)-1);
    switchTab(type);
    if(type==='furniture') {kind=Object.keys(raw.skins||{})[0]||'bed';render();}
    note('已预览'+bundleNames[type]+'「'+raw.name+'」，点击应用后生效。');
  });
  el('kitExport').onclick=async()=>{
    try {
      const doc=validThemeWithType(value);
      const zip=exportBundle(doc,tab,suit);
      setBusy(true);
      send({type:'bundleExport',data:bundleBase64(new Uint8Array(await zip.arrayBuffer()))});
    } catch(e) {setBusy(false);note(e.message,true);}
  };
  el('kitSave').onclick=()=>{
    try {
      pending=reset?null:validThemeWithType(value);
      if(pending)delete pending.type;
      setBusy(true);note('正在保存到账号…');
      send({type:'saveTheme',pack:pending});
    } catch(e) {setBusy(false);note(e.message,true);}
  };
  function preview(layout,t) {
    t=performance.now()-started;
    const l=newLife(t);
    l.pos={x:405,y:424};
    const outfit=value.outfits?.[previewSuit];
    l.outfit=outfit ? (value.actions?1:outfits.length)+previewSuit : 0;
    const kindFor=tab==='furniture'?kind:action==='sitEat'?'chair':Object.keys(types).find(k=>types[k][3]===action);
    let f=layout.find(obj=>obj.kind===kindFor);
    if(!f && kindFor){
      f=defaults().find(obj=>obj.kind===kindFor);
      if(f.parent&&!get(layout,f.parent)) Object.assign(f,{parent:'',x:520,y:402});
      layout=[...layout,f];
    }
    if (f) {
      const pos=world(layout,f);
      l.pos=['bed','chair','rug'].includes(f.kind)?pos:{x:clamp(pos.x+(pos.x<450?92:-92),80,820),y:clamp(pos.y+45,180,550)};
      l.task={done:true,steps:[{...l.pos,t}],action:action==='sitEat'?'eat':action,id:f.id,arrive:t-t%6000,seat:action==='sitEat'?f.id:''};
    }
    if(action==='walk'){
      l.task={done:false,action:'play',id:'rug',steps:[{x:235,y:445,t:t-t%5200},{x:635,y:445,t:t-t%5200+5200}],edge:t-t%5200+5200,arrive:t-t%5200+5200};
    }
    let room=value.actions && !value.actions.stand ? {...value,actions:undefined} : value;
    if (outfit && !outfit.actions?.stand) {
      l.outfit=0;
      room={...room, outfits:[]};
    }
    const frames=(outfit||value).actions?.[action];
    return {life:l,layout,room,action,frame:paused && frames?.[selectedFrame]?selectedFrame:null};
  }
  return {open,finish,preview,refreshRoles,get active(){return dialog.open;}};
}
