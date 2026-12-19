'use strict'
let nest
const personalPath='private/messages?view=nest&v=2'
async function openNest(id,group=0,owner=true) {
  let legacy=false
  if(!id){
    try {
      const result=await api('whales/me')
      if(!result.whale)return whaleSettings()
      id=result.whale.id
    }catch(e){
      if(e.status!==404)throw e
      const presence=await api(personalPath+'&presence=1')
      if(typeof presence.qqBusy!=='boolean')throw e
      legacy=true;id=me.id
    }
  }
  const path='whales/'+id+'/nest', query='?group='+group
  const details=legacy?{whale:{name:'鲸鲸'}}:await api(path+query)
  const frame=node('iframe','')
  frame.title=details.whale.name+'的小窝'
  const send=data=>{if(nest===state)frame.contentWindow?.postMessage(data,'*')}
  const state=nest={frame,send,owner,legacy,details,path,query,storageKey:env.origin+'#'+(legacy?'personal-':'')+id}
  dialog.className='room'
  const toolbar=node('header','bar',node('h2','',frame.title),row(owner&&!legacy&&details.studio&&button('导入素材包',()=>send({type:'openPacks'})),
    button('关闭小窝',closePanel)))
  dialog.replaceChildren(toolbar,frame)
  if(!dialog.open)dialog.showModal()
  frame.src='nest.html'
  if(legacy) {
    const poll=async()=>{
      if(nest!==state)return
      try{const result=await api(personalPath+'&presence=1');send({type:'presence',qqBusy:!!result.qqBusy})}
      catch{send({type:'presence',qqBusy:false})}
      if(nest===state)setTimeout(poll,2000)
    }
    setTimeout(poll,1200)
  }
}
dialog.addEventListener('close',()=>{if(!dialog.open)nest=null})
window.addEventListener('message',async e=>{
  const room=nest
  if(!room||!dialog.open||e.source!==room.frame.contentWindow||typeof e.data!=='string'||e.data.length>8000000)return
  let cmd
  try{cmd=JSON.parse(e.data)}catch{return}
  const {send,details,path,query,owner,legacy,storageKey}=room
  if(cmd.type==='ready') {
    send({type:'configuration',memory:true,pack:details.pack||null,storageKey,studio:!!details.studio})
    return
  }
  try{
    if(['saveTheme','bundleExport'].includes(cmd.type)&&owner&&details.studio) {
      if(cmd.type==='bundleExport'){
        await native('save',{data:cmd.data});send({type:'themeResult',exported:true})
      }else{
        await put('whales/me/nest',cmd.pack||{reset:true})
        details.pack=cmd.pack;send({type:'themeResult',saved:true})
      }
      return
    }
    if(e.data.length>32000||!/^[a-f0-9]{32}$/.test(cmd.id))return
    if(cmd.type==='studio'&&details.studio) {
      const result=await post(path+'/studio'+query,cmd)
      if(result.life)room.synced=true
      send(result)
    }
    if(cmd.type==='event'&&['enter','feed','poke'].includes(cmd.action)){
      if(legacy){
        if(cmd.action==='feed')return
        let reply=await post(personalPath,cmd)
        send(reply)
        for(let i=0;nest===room&&reply.status==='pending'&&i<80;i++){
          await new Promise(resolve=>setTimeout(resolve,i<12?450:1200))
          if(nest!==room)return
          reply=await api(personalPath+'&id='+cmd.id)
          send(reply)
        }
      }else{
        await post(path+'/visit'+query,cmd)
        send({id:cmd.id,status:'done',reply:cmd.action==='poke'?'噗噜！':null})
      }
    }
  }catch(err){
    send(cmd.type==='studio'?{type:'studio',id:cmd.id,error:err.message}:cmd.type==='event'?{id:cmd.id,status:'failed'}:{type:'themeResult',error:err.message})
  }
})
