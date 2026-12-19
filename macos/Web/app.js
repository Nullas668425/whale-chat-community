'use strict'
let pollTimer, groupList=[], inviteList=[], currentLayout='', drafts=new Map()
function stopPolling(){
  clearInterval(pollTimer);clearInterval(groupTimer);generation++
  current=null
}
async function enter(account) {
  stopPolling()
  me=account
  const scope=generation
  personal=false;fish=null;currentLayout=''
  app.className='shell'
  const sidebar=node('aside','')
  const nav=node('nav','');nav.id='groups'
  const profileButton=button('',profile,'person');profileButton.id='profile'
  sidebar.append(profileButton,nav,node('footer','',
    button('⌂　我的小窝',()=>openNest(),'hero'),
    button('鲸鱼与模型',whaleSettings),
    button('用量与花费',spending),
    button('鲸鱼进群',fishInvites),
    button('退出登录',()=>confirmAction('退出当前账号？本机服务仍会保持原有状态。',leave),'signout')))
  const chat=node('section','chat');chat.id='chat'
  app.replaceChildren(sidebar,chat)
  refreshProfile()
  try { fish=(await api('whales/me')).whale }
  catch(e){ if(e.status===404)personal=true; else problem(e) }
  await openChat(null)
  await refreshGroups().catch(problem)
  if(scope!==generation)return
  groupTimer=setInterval(()=>refreshGroups().catch(()=>{}),7000)
  pollTimer=setInterval(()=>refresh().catch(()=>{}),1400)
  if(me.profilePending&&!env.test)profile(true)
}
function refreshProfile() {
  $('profile').replaceChildren(avatar(me.displayName,me.avatarUrl),box(node('b','',me.displayName),hint(me.email)))
}
async function refreshGroups(){
  const scope=generation, g=await api('groups')
  if(scope!==generation)return
  groupList=g.groups||[];inviteList=g.invitations||[]
  if(current?.group&&!groupList.some(x=>x.id===current.group.id)) {
    show('你已不在这个群聊中')
    closePanel();await openChat(null)
  }
  drawGroups()
}
function drawGroups(){
  const id=current?.group?.id
  const layout=JSON.stringify([id,groupList,inviteList,fish?.name,fish?.avatar])
  if(currentLayout===layout)return
  currentLayout=layout
  const nav=$('groups')
  const entry=(g,name,description)=>button(row(avatar(name,g?null:fish?.avatar,!g),box(node('b','',name),hint(description))),()=>openChat(g),'conversation'+(id===g?.id?' chosen':''))
  nav.replaceChildren(heading('会话'),entry(null,'我的鲸鱼',fish?.name||'专属私聊'),
    ...groupList.map(g=>entry(g,g.name,g.memberCount+' 位成员')),
    button('＋　新建群聊',()=>promptAction('新建群聊','群名称',async name=>{
      const result=await post('groups',{name});await refreshGroups()
      await openChat(groupList.find(g=>g.id===result.group.id)||result.group)
    }),'link'))
  if(inviteList.length)nav.append(heading('群聊邀请'))
  for(const inv of inviteList){
    const respond=async action=>{await post('invitations/'+inv.id+'/'+action);await refreshGroups()}
    nav.append(box(inv.groupName,hint(inv.inviterName+' 邀请你加入'),row(button('加入',()=>respond('accept')),button('拒绝',()=>respond('decline')))))
  }
}
async function openChat(group) {
  if(current?.recording)await stopVoice(current,true)
  if(current) drafts.set(current.route,{text:current.editor.value,media:current.media})
  const route=group?'groups/'+group.id+'/messages':'messages'
  const draft=drafts.get(route)
  const editor=input(draft?.text||'','area',group?'给群聊发消息…':'给我的鲸鱼发消息…')
  editor.id='editor'
  const feed=node('div','feed');feed.id='feed'
  const progress=hint('正在同步…'),history=button('查看更早的消息',()=>refresh(true),'earlier')
  history.hidden=true
  feed.append(history)
  const c=current={route,group,feed,editor,progress,history,media:draft?.media||[],messages:new Map(),profiles:new Map(),mediaRow:node('div','previews'),outbox:node('div','outbox'),recording:false}
  const title=group?.name||'我的鲸鱼'
  const tools=group ? [button('群成员',()=>members(group)),button('群里的鲸鱼',()=>groupWhales(group)),
    group.isOwner&&button('邀请群友',()=>promptAction('邀请群友','对方的注册邮箱',async email=>{await post('groups/'+group.id+'/invitations',{email});show('已发送邀请')}))] :
    [button('私聊设置',()=>behavior(true))]
  const header=node('header','bar',row(avatar(title,group?null:fish?.avatar,!group),box(node('h2','',title),progress)),row(...tools))
  const compose=node('div','compose',c.mediaRow,editor,
    node('div','bar',row(button('表情',()=>stickers(c)),button('图片或视频',()=>chooseFiles(c)),button('语音',()=>voice(c))),
    row(hint('⇧ Enter 换行'),primary('发送　↵',()=>send(c)))))
  $('chat').replaceChildren(header,feed,c.outbox,compose)
  let lastTyping=0
  editor.oninput=()=>{
    if(!group&&editor.value&&Date.now()-lastTyping>1800){lastTyping=Date.now();post('whales/typing',{typing:true}).catch(()=>{})}
  }
  editor.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send(c).catch(problem)}}
  editor.onpaste=e=>{
    const files=[...e.clipboardData.files].filter(f=>f.type.startsWith('image/'))
    if(files.length){e.preventDefault();try{addFiles(c,files)}catch(err){problem(err)}}
  }
  editor.ondragover=e=>e.preventDefault()
  editor.ondrop=e=>{e.preventDefault();try{addFiles(c,[...e.dataTransfer.files])}catch(err){problem(err)}}
  drawMedia(c)
  drawGroups()
  editor.focus()
  await refresh()
}
async function refresh(earlier=false) {
  const c=current
  if(!c||c.loading)return
  c.loading=true
  const feed=c.feed
  try {
    const cursor=earlier?'&before='+c.first:c.last?'&after='+c.last:''
    const result=await api(c.route+'?limit=50'+cursor)
    if(current!==c)return
    for(const person of result.profiles||[])c.profiles.set(person.id,person)
    const initial=!c.last
    const near=feed.scrollHeight-feed.scrollTop-feed.clientHeight<115
    if(initial||earlier)c.history.hidden=!result.hasMore
    const batch=document.createDocumentFragment(),oldHeight=feed.scrollHeight
    if(result.messages.length)c.empty?.remove()
    if(initial&&!result.messages.length&&!c.empty) {
      c.empty=node('div','empty',avatar('鲸鱼',fish?.avatar,true),heading(c.group?'和大家打个招呼吧':'今天想聊点什么？'),
        hint(c.group?'可以邀请群友和鲸鱼加入。':fish||personal?'发一条消息，开始今天的聊天。':'先创建角色，再选择模型。'))
      if(!fish&&!c.group&&!personal)c.empty.append(primary('鲸鱼与模型',whaleSettings))
      feed.append(c.empty)
    }
    for(const msg of result.messages) {
      if(c.messages.has(msg.id))continue
      c.first=Math.min(c.first||msg.id,msg.id);c.last=Math.max(c.last||0,msg.id)
      c.messages.set(msg.id,msg)
      batch.append(messageNode(c,msg))
    }
    if(earlier) {c.history.after(batch);feed.scrollTop+=feed.scrollHeight-oldHeight}
    else {feed.append(batch);if(near||initial)feed.scrollTop=feed.scrollHeight}
    c.progress.textContent=result.replyStatus||(c.group?c.group.memberCount+' 位成员':'●  专属私聊')
  } catch(e){
    c.progress.textContent=e.status===401?'登录已过期':'连接中断，正在重试…'
    if(e.status===401&&current===c){stopPolling();closePanel();await native('logout');await native('switch')}
  } finally{c.loading=false}
}
function messageNode(c,m) {
  const mine=m.senderAccountId===me.id||(!c.group&&m.role==='user')
  const author=mine?me:c.profiles.get(m.senderAccountId)
  const name=mine?me.displayName:author?.displayName||m.speakerName||fish?.name||'鲸鱼'
  const image=author?.avatarUrl||(m.whaleId?'/api/whales/'+m.whaleId+'/avatar?group='+(c.group?.id||0):null)
  const photo=avatar(name,image,!!m.whaleId)
  const body=node('div','bubble')
  const text=m.text||''
  let pivot=0
  for(const a of m.attachments||[]) {
    const at=a.offset??text.length
    body.append(text.slice(pivot,at),attachment(a,c))
    pivot=at
  }
  body.append(text.slice(pivot))
  const quote=()=>{c.editor.value='>>'+m.id+' '+c.editor.value.replace(/^>>\d+\s*/,'');c.editor.focus()}
  const when=new Date(m.createdAt)
  const stamp=when.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
  const label=row(hint(name+' · '+stamp),c.group&&button('引用',quote,'quote'))
  const result=node('article',mine?'mine':'',photo,box(label,body))
  if(c.group)result.oncontextmenu=e=>{if(!window.getSelection().toString()){e.preventDefault();quote()}}
  return result
}
async function send(c,audio) {
  if(c!==current||c.recording)return
  let text=audio?'':c.editor.value
  const files=audio?[]:c.media
  if(!audio&&!text.trim()&&!files.length)return
  const body={clientId:uid(),text}
  if(audio)body.audio={data:audio}
  if(!audio){c.editor.value='';c.media=[];drawMedia(c)}
  const record=node('div','delivery')
  c.outbox.append(record)
  c.editor.focus()
  async function attempt(){
    try{
      record.replaceChildren(hint('正在发送 · '+(text.slice(0,35)||'媒体消息')))
      if(files.length){
        body.media=[]
        for(const item of files){
          const source=item.stickerId?{stickerId:item.stickerId}:{assetId:await upload(item)}
          body.media.push({...source,offset:Math.min(text.length,item.offset)})
        }
        body.media.sort((a,b)=>a.offset-b.offset)
      }
      await post(c.route,body)
      record.remove()
      if(current===c){c.feed.scrollTop=c.feed.scrollHeight;await refresh()}
    }catch(e){
      record.replaceChildren(node('span','error',e.message+' · '+(text.slice(0,20)||'媒体消息')),button('重试',attempt),button('取消发送',()=>record.remove()))
    }
  }
  await attempt()
}
async function run(){
  env=await native('init')
  const status=await api('status')
  if(env.test) {
    try { await selfCheck(status) }catch(e){await native('check',{error:e.message})}
  } else auth(status)
}
run().catch(e=>app.replaceChildren(box(e.message,button('返回',()=>native('switch')))))
