'use strict'
function photoInput() {
  const upload=input('','file')
  upload.accept='image/jpeg,image/png'
  const clear=input(false,'checkbox')
  upload.onchange=()=>clear.checked=false
  return {ui:box(field('头像',upload),field('恢复默认头像',clear)),async value(forWhale=false){
    if(clear.checked)return forWhale?'':null
    if(!upload.files.length)return undefined
    const img=new Image(),url=URL.createObjectURL(upload.files[0])
    try{
      img.src=url
      await img.decode()
      const canvas=document.createElement('canvas')
      const side=Math.min(img.naturalHeight,img.naturalWidth)
      canvas.width=canvas.height=320
      canvas.getContext('2d').drawImage(img,(img.naturalWidth-side)/2,(img.naturalHeight-side)/2,side,side,0,0,320,320)
      const jpeg=canvas.toDataURL('image/jpeg',.85)
      return forWhale?jpeg:jpeg.split(',')[1]
    }finally{URL.revokeObjectURL(url)}
  }}
}
const genderLabels={'':'未填写',female:'女',male:'男',other:'其他'}
function profile(first=false) {
  const name=input(me.displayName),signature=input(me.signature),gender=select(genderLabels,me.gender)
  const birthday=input(me.birthday,'date'),shareGender=input(me.shareGender,'checkbox'),shareBirthday=input(me.shareBirthday,'checkbox')
  const photo=photoInput()
  async function update(skip){
    const data=skip?{skip:true}:{displayName:name.value,signature:signature.value,gender:gender.value,birthday:birthday.value,
      shareGender:shareGender.checked,shareBirthday:shareBirthday.checked,avatar:await photo.value()}
    me=(await put('me',data)).account
    refreshProfile()
    closePanel()
  }
  panel('个人资料',row(avatar(me.displayName,me.avatarUrl),me.email),field('昵称',name),field('个性签名',signature),photo.ui,
    row(field('性别',gender),field('生日',birthday)),field('群资料卡显示性别',shareGender),field('群资料卡显示生日月日',shareBirthday),
    row(primary('保存资料',()=>update(false)),first&&button('稍后设置',()=>update(true))))
}
async function whaleSettings(){
  const config=await api('whales/me')
  fish=config.whale
  const name=input(fish?.name),persona=input(fish?.persona,'area'),photo=photoInput()
  const saved=config.connection||{}
  const options=Object.fromEntries(config.endpoints.map(url=>[url,url.includes('api.openai.com/')?'OpenAI':url.includes('api.deepseek.com/')?'DeepSeek':url]))
  if(config.allowCustomEndpoints)options.custom='自定义兼容接口'
  const picker=select(options,saved.endpoint?(config.endpoints.includes(saved.endpoint)?saved.endpoint:'custom'):config.endpoints[0])
  const url=input(saved.endpoint||picker.value),key=input('','password','同一接口留空可沿用已保存的密钥')
  const model=input(saved.model,'text','模型 ID')
  const custom=field('HTTPS Chat Completions 地址',url)
  custom.hidden=picker.value!=='custom'
  const effort=select({default:'默认',none:'无',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高'},saved.reasoningEffort||'default')
  const models=select({},'')
  models.hidden=true
  models.onchange=()=>model.value=models.value
  picker.onchange=()=>{
    custom.hidden=picker.value!=='custom'
    key.value='';model.value='';models.hidden=true;effort.value='default'
    url.value=custom.hidden?picker.value:''
  }
  const endpoint=()=>picker.value==='custom'?url.value.trim():picker.value
  const connection=()=>({endpoint:endpoint(),model:model.value.trim(),apiKey:key.value.trim(),reasoningEffort:effort.value})
  async function fetchList(){
    const results=await post('whales/models',{endpoint:endpoint(),apiKey:key.value.trim()})
    if(!results.models.length)throw Error('接口没有返回可用模型')
    models.replaceChildren(...results.models.map(x=>new Option(x.name?x.name+' · '+x.id:x.id,x.id)))
    if(results.models.some(x=>x.id===model.value))models.value=model.value
    model.value=models.value
    models.hidden=false
  }
  panel('鲸鱼与模型',heading('角色资料'),field('名字',name),field('性格与人设',persona),photo.ui,
    primary('保存角色',async()=>{
      fish=(await put('whales/me',{name:name.value,persona:persona.value,avatar:await photo.value(true)})).whale
      imageCache.clear();drawGroups();show('角色已保存')
      if(!current.group)await openChat(null)
    }),
    heading('模型服务'),field('服务商',picker),custom,field('API 密钥',key),button('获取模型列表',fetchList),models,
    field('模型 ID',model),config.supportsReasoningEffort&&field('思考强度',effort),hint('测试连接会向模型发起一次请求，可能产生费用。'),
    row(button('测试连接',async()=>{await post('whales/model/test',connection());show('连接成功')}),
      primary('保存模型',async()=>{await put('whales/model',connection());key.value='';show('模型已保存')}),
      button('移除模型',()=>confirmAction('移除模型设置和已保存的密钥？',()=>del('whales/model')),'danger')),
    heading('聊天偏好'),row(button('私聊设置',()=>behavior(true)),button('群聊设置',()=>behavior(false)),button('表情包管理',()=>fishStickers(false))))
}
async function behavior(priv){
  const route='whales/behavior'+(priv?'/private':'')
  const {options:o}=await api(route), controls={}
  const entry=(key,label,options)=>{
    const value=o[key]
    if(value===undefined)return false
    const el=options?select(options,value):Array.isArray(value)?input(value.join('，')):input(value,typeof value==='number'?'number':typeof value==='boolean'?'checkbox':'text')
    controls[key]=el
    return field(label,el)
  }
  panel(priv?'私聊设置':'群聊设置',heading('聊天风格'),
    row(entry('replyStyle','回复风格',{natural:'自然',lively:'活泼',persona:'按角色性格决定'}),entry('talkLevel','话痨程度',{0:'简短',1:'适中',2:'健谈'})),
    row(entry('minBubbles','最少气泡',null),entry('maxBubbles','最多气泡'),entry('typingSpeed','每秒字数')),
    priv&&entry('mergeMessages','合并连续消息'),heading('回复频率与唤醒'),
    !priv&&row(entry('diveMinSeconds','最短潜水（秒）'),entry('diveMaxSeconds','最长潜水（秒）')),
    row(entry('minWakesPerMinute','每分钟最少回复（轮）'),entry('maxWakesPerMinute','每分钟最多回复（轮）')),
    entry('replyProbability','普通接话概率（%）'),
    !priv&&row(entry('wakeOnMention','@ 唤醒'),entry('wakeOnName','名字唤醒'),entry('wakeOnQuote','引用唤醒')),
    !priv&&entry('wakeKeywords','唤醒关键词（逗号分隔）'),
    heading('主动发言'),entry('proactive','允许主动发言'),
    row(entry('quietSeconds','安静时长（秒）'),entry('proactiveProbability','主动发言概率（%）')),
    heading('主人识别与表情'),field('主人账号提示',Object.assign(input(me.email),{disabled:true})),
    row(entry('ownerEmail','主人邮箱'),entry('ownerTitle','主人称呼')),
    row(entry('autoSaveStickers','自动收藏表情'),entry('autoSendStickers','主动使用表情')),
    button(priv?'管理私聊表情包':'管理鲸鱼表情包',()=>fishStickers(priv)),
    primary('保存设置',async()=>{
      const values={...o}
      for(const [key,el] of Object.entries(controls)){
        const v=read(el)
        values[key]=typeof o[key]==='number'?Number(v):Array.isArray(o[key])?words(v):v
      }
      await put(route,values);closePanel();show('设置已保存')
    }))
}
async function spending(){
  const d=await api('whales/spending')
  const summary=(title,s)=>node('div','stat',hint(title),node('b','',s.costs.length?'¥'+s.costs[0].amount.toFixed(6):s.calls?'暂无估算':'¥0.00'),
    hint(s.calls+' 次 · 输入 '+s.input+' / 输出 '+s.output),hint('用量缺失 '+s.missingUsage+' · 未定价 '+s.unpriced))
  const money=select({CNY:'人民币',USD:'美元'},d.rates?.currency||'CNY')
  const prices=['input','cached','output'].map(k=>input(d.rates?.[k]??0,'number'))
  panel('用量与花费',hint('按北京时间统计，金额为人民币估算。1 美元按 '+d.usdToCny+' 元折算。'),
    ...[summary('今日',d.today),summary('近 7 天',d.week),summary('累计',d.total)],
    heading('近 7 天各模型'),...d.byModel.map(x=>row(x.model,hint(x.calls+' 次 · 输入 '+x.input+' / 输出 '+x.output))),
    d.currentModel&&box(heading('模型单价 · '+d.currentModel),hint('每百万 Token，修改仅影响后续记录。'),
      field('币种',money),row(field('输入',prices[0]),field('缓存命中',prices[1]),field('输出',prices[2])),
      primary('保存单价',async()=>{const [input,cached,output]=prices.map(read)
        await put('whales/spending/rates',{model:d.currentModel,endpoint:d.currentEndpoint,currency:money.value,input,cached,output})
        await spending();show('单价已保存')
      })))
}
async function members(group) {
  const path='groups/'+group.id+'/members'
  const data=await api(path)
  panel('群成员',...data.members.map(m=>row(button(m.displayName,async()=>{
    const {profile:p}=await api(path+'/'+m.id)
    panel('群成员资料',row(avatar(p.displayName,p.avatarUrl),p.displayName),p.signature||'暂无签名',hint([genderLabels[p.gender],p.birthday].filter(Boolean).join(' · ')),button('返回群成员',()=>members(group)))
  }),hint(m.memberRole==='owner'?'群主':m.email||'成员'),group.isOwner&&m.id!==me.id&&button('移出',()=>confirmAction('将 '+m.displayName+' 移出群聊？',()=>del(path+'/'+m.id)),'danger'))))
}
async function fishInvites(){
  const items=(await api('whales/invitations')).invitations
  panel('鲸鱼进群',!items.length&&hint('目前没有待处理的邀请或申请。'),
    ...items.map(i=>{
      const respond=async op=>{await post('whales/invitations/'+i.id+'/'+op);await fishInvites()}
      return row(i.whaleName+' · '+i.groupName,!!i.canRespond&&primary('同意',()=>respond('accept')),button(i.canRespond?'拒绝':'撤回',()=>respond('decline')))
    }))
}
async function groupWhales(g) {
  const path='groups/'+g.id+'/whales'
  const d=await api(path)
  const invite=async id=>{const result=await post(path+'/'+id);await groupWhales(g);show(result.joined?'已进群':'已提交邀请或申请')}
  const available=d.available.filter(w=>!d.whales.some(x=>x.id===w.id))
  panel('群里的鲸鱼',!d.whales.length&&hint('群里暂时没有鲸鱼。'),
    ...d.whales.map(w=>row(avatar(w.name,'/api/whales/'+w.id+'/avatar?group='+g.id,true),w.name,
      button('@ 提及',()=>{closePanel();current.editor.value+=' @'+w.id+' ';current.editor.focus()}),
      button('访问小窝',()=>openNest(w.id,g.id,w.owned)),
      w.owned&&button('设置唤醒',()=>wake(path+'/'+w.id+'/wake',w.wake,g)),
      (w.owned||d.groupOwner)&&button('移出',()=>confirmAction('让 '+w.name+' 离开本群？',()=>del(path+'/'+w.id)),'danger'))),
    !!available.length&&heading('邀请鲸鱼'),...available.map(w=>button(w.name+' · '+w.ownerName,()=>invite(w.id))),
    !d.groupOwner&&!!d.ownWhale&&!d.whales.some(w=>w.owned)&&primary('申请让我的鲸鱼进群',()=>invite(d.ownWhale)))
}
async function wake(path,o,g){
  const people=(await api('groups/'+g.id+'/members')).members
  const fields={active:'允许群聊回复',mention:'@ 唤醒',name:'名字唤醒',quote:'引用唤醒',sample:'随机抽样（%）',cooldownSeconds:'冷却时间（秒）',warmupMinutes:'暖场间隔（分钟，0 为关闭）'}
  const controls={},speakers=new Map()
  const keys=input(o.keywords.join('，'))
  panel('设置本群唤醒',...Object.entries(fields).map(([k,title])=>{
    const el=input(o[k],typeof o[k]==='boolean'?'checkbox':'number');controls[k]=el;return field(title,el)
  }),field('关键词（逗号分隔）',keys),heading('指定发言者'),...people.map(person=>{
    const chk=input(o.speakers.includes(person.id),'checkbox')
    speakers.set(person.id,chk);return field(person.displayName,chk)
  }),primary('保存唤醒规则',async()=>{
    await put(path,{...Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,read(v)])),keywords:words(keys.value),
      speakers:[...speakers].filter(([,el])=>el.checked).map(([id])=>id)})
    closePanel();show('已保存本群唤醒规则')
  }))
}
