'use strict'
// Only the application bundle may call this bridge. Treat every server string as text.
async function native(op, data={}) {
  const response = await window.webkit.messageHandlers.whale.postMessage(JSON.parse(JSON.stringify({op,...data})))
  if(response.failure) throw Object.assign(new Error(response.failure),{status:response.status})
  return response.result
}
const $ = id=>document.getElementById(id)
const api = (path,method='GET',body)=>native('api',{path:'/api/'+path,method,...(body===undefined?{}:{body})})
const post = (path,body={})=>api(path,'POST',body)
const put = (path,body)=>api(path,'PUT',body)
const del = path=>api(path,'DELETE')
const words = value=>value.split(/[,，、\n]/).map(x=>x.trim()).filter(Boolean)
const uid=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')
const dialog=$('sheet'), app=$('app')
let env, me, fish, current, personal=false, toastTimer, groupTimer, generation=0
function node(tag,cls,...children) {
  const el=document.createElement(tag)
  el.className=cls
  el.append(...children.flat().filter(x=>x!==false && x!=null))
  return el
}
const box=(...items)=>node('div','stack',...items)
const row=(...items)=>node('div','row',...items)
const hint=text=>node('span','hint',text)
const heading=text=>node('h3','',text)
function show(text) {
  const el=$('toast')
  if(dialog.open) {const message=dialog.querySelector('.error');if(message){message.textContent=text;return}}
  el.hidden=false; el.textContent=text
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>el.hidden=true,4200)
}
function problem(e) {
  const text=e.message || String(e)
  if(dialog.open && dialog.querySelector('.error')) dialog.querySelector('.error').textContent=text
  else show(text)
}
function button(text,action,cls='') {
  const b=node('button',cls,text)
  b.type='button'
  b.onclick=async()=>{
    b.disabled=true
    try { await action(b) } catch(e){ problem(e) } finally { b.disabled=false }
  }
  return b
}
const primary=(text,action)=>button(text,action,'primary')
function input(value='',type='text',placeholder='') {
  const el=document.createElement(type==='area'?'textarea':'input')
  if(type!=='area') el.type=type
  if(type==='checkbox') el.checked=!!value
  else el.value=value??''
  el.placeholder=placeholder
  el.autocomplete='off'
  return el
}
function select(options,value) {
  const el=document.createElement('select')
  for(const [key,label] of Object.entries(options)) el.add(new Option(label,key))
  el.value=value??''
  return el
}
const field=(label,control)=>node('label',control.type==='checkbox'?'check':'field',...(control.type==='checkbox'?[control,label]:[label,control]))
const read=el=>el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value
function panel(title,...items) {
  dialog.className=''
  dialog.replaceChildren(node('header','bar',node('h2','',title),button('关闭',closePanel)),node('div','sheet-body',...items,node('div','error')))
  if(!dialog.open)dialog.showModal()
  dialog.querySelector('.sheet-body').scrollTop=0
}
function closePanel(){ dialog.close();dialog.replaceChildren();dialog.className='' }
dialog.addEventListener('cancel',e=>{e.preventDefault();closePanel()})
function confirmAction(text,fn) {
  panel('确认操作',node('p','',text),row(button('取消',closePanel),button('确认',async()=>{await fn();closePanel()},'danger')))
}
function promptAction(title,label,fn) {
  const val=input()
  panel(title,field(label,val),primary('确定',async()=>{await fn(val.value.trim());closePanel()}))
  val.focus()
}
function avatar(name,url,whale=false) {
  const el=node('span','avatar',whale?'':' '+Array.from(name||'我')[0])
  if(whale)el.append(Object.assign(new Image(),{src:'whale.png',alt:''}))
  if(url) {
    const img=new Image()
    img.onload=()=>el.replaceChildren(img)
    if(/^data:image\/(jpeg|png);base64,/.test(url))img.src=url
    else if(/^\/api\/(attachments\/avatar\/|groups\/\d+\/members\/\d+\/avatar\/|whales\/\d+\/avatar\?group=)/.test(url)) {
      cachedImage(url).then(src=>img.src=src).catch(()=>{})
    }
  }
  return el
}
const imageCache=new Map()
async function binary(path) {
  if(!path.startsWith('/api/'))throw Error('附件地址无效')
  const {mime,data}=await native('api',{path,binary:true})
  return {mime,data,src:'data:'+mime+';base64,'+data}
}
function cachedImage(url) {
  if(!imageCache.has(url)) {
    if(imageCache.size>120)imageCache.delete(imageCache.keys().next().value)
    imageCache.set(url,binary(url).then(x=>x.src))
  }
  return imageCache.get(url)
}
function auth(status,mode=status.bootstrapRequired?'register':'login',prev={}) {
  const v=prev.email===undefined ? (env.saved||{}) : prev
  const email=input(v.email,'email','你的邮箱'), password=input(v.password,'password','10 至 128 个字符')
  const name=input(v.displayName), token=input('','password'), code=input('','text','六位验证码')
  const remember=input(!!v.password,'checkbox'), automatic=input(!!env.auto,'checkbox')
  automatic.onchange=()=>{if(automatic.checked)remember.checked=true}
  remember.onchange=()=>{if(!remember.checked)automatic.checked=false}
  const login=mode==='login', reg=mode==='register', reset=mode==='reset', verify=mode==='verify'
  const title=login?'登录鲸语湾':reg?(status.bootstrapRequired?'创建首位管理员':'注册账号'):reset?'找回密码':verify?'验证邮箱':'重置密码'
  const error=node('div','error')
  const submit=primary(reset?'发送验证码':login?'登录':reg?'注册并进入':'确认',async()=>{
    error.textContent=''
    try{
      const form={email:email.value.trim(),password:password.value,displayName:name.value.trim(),bootstrapToken:token.value.trim()}
      if(!form.email)throw Error('请填写邮箱')
      if(reset){await post('auth/reset/request',{email:form.email});auth(status,'new',{email:form.email});return}
      if(mode==='new'){await post('auth/reset/verify',{email:form.email,code:code.value.trim(),password:form.password});auth(status,'login',{email:form.email});show('密码已重置，请重新登录');return}
      const result=await (login ? post('auth/login',{email:form.email,password:form.password}) :
        verify ? post('auth/register/verify',{email:form.email,code:code.value.trim()}) :
        post('auth/register'+(status.emailVerificationRequired?'/request':''),form))
      if(result.verificationRequired){auth(status,'verify',form);return}
      try { await native('remember',{email:form.email,password:remember.checked?form.password:'',auto:automatic.checked}) }
      catch(e){show(e.message)}
      env.saved=null;env.auto=false
      await enter(result.account)
    }catch(e){error.textContent=e.message;if(me)show(e.message)}
  })
  const form=node('form','auth stack',node('h1','',title),hint(env.origin),
    field('邮箱',email),reg&&field('昵称',name),
    reg&&status.bootstrapRequired&&field('管理员初始化密钥',token),
    reg&&status.bootstrapRequired&&hint(env.local?'从 Mac 菜单栏的鲸语湾服务中复制管理员初始化密钥。':'请向服务器管理员获取初始化密钥。'),
    (verify||mode==='new')&&field('验证码',code),!reset&&!verify&&field(mode==='new'?'新密码':'密码',password),
    (login||reg||verify)&&row(field('记住地址和密码',remember),field('自动登录',automatic)),error,submit,
    row(login&&status.registrationOpen&&button('注册',()=>auth(status,'register',{email:email.value}),'link'),
      login&&status.emailDeliveryConfigured&&button('忘记密码',()=>auth(status,'reset',{email:email.value}),'link'),
      !login&&button('返回登录',()=>auth(status,'login',{email:email.value}),'link'),
      button('切换社区',()=>native('switch'),'link')))
  form.onsubmit=e=>{e.preventDefault();submit.click()}
  form.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.target.tagName==='INPUT'){e.preventDefault();submit.click()}}
  app.className='auth-page'
  app.replaceChildren(form)
  if(login&&env.auto&&v.password){env.auto=false;submit.click()}
}
async function leave() {
  await post('logout')
  await native('logout')
  stopPolling()
  await native('switch')
}
