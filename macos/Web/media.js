'use strict'
function fileData(blob) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result.split(',')[1])
    reader.onerror=()=>reject(Error('文件读取失败'))
    reader.readAsDataURL(blob)
  })
}
async function upload(item){
  const path='attachments/uploads',file=item.file
  let info
  if(item.uploadId) {
    try{info=await api(path+'/'+item.uploadId)}
    catch(e){if(e.status!==404)throw e}
  }
  if(!info)info=await post(path,{size:file.size,kind:item.kind})
  if(!/^[a-f0-9-]{36}$/.test(info.id)||info.partSize!==1048576||!Number.isInteger(info.received)||info.received<0||info.received>file.size)throw Error('上传进度无效')
  item.uploadId=info.id
  if(info.ready)return info.id
  const route=path+'/'+info.id
  for(let start=info.received;start<file.size;start+=info.partSize) {
    const data=await fileData(file.slice(start,start+info.partSize))
    await native('api',{method:'PUT',path:'/api/'+route+'?offset='+start,raw:data})
  }
  await post(route+'/finish')
  return info.id
}
function chooseFiles(c,sticker=false) {
  const pick=input('','file')
  pick.multiple=!sticker
  pick.accept='image/png,image/jpeg,image/gif'+(sticker?'':',video/mp4,video/webm,video/quicktime')
  pick.onchange=async()=>{
    try{
      if(!pick.files.length||c!==current)return
      if(sticker) {
        await post('attachments/stickers',{uploadId:await upload({file:pick.files[0],kind:'image'})})
        await stickers(c)
      }else addFiles(c,[...pick.files])
    }catch(e){problem(e)}
  }
  pick.click()
}
function addFiles(c,files){
  if(c.media.length+files.length>8)throw Error('每条消息最多 8 个附件')
  const add=files.map(file=>({file,offset:c.editor.selectionStart,kind:file.type.startsWith('video/')?'video':'image'}))
  if([...c.media,...add].filter(x=>x.kind==='video').length>1)throw Error('每条消息最多一段视频')
  for(const entry of add){
    if(entry.file.size>(entry.kind==='video'?200:10)*1024*1024)throw Error('图片上限 10 MB，视频上限 200 MB。')
  }
  for(const entry of add) {
    entry.url=URL.createObjectURL(entry.file)
    c.media.push(entry)
  }
  drawMedia(c)
}
function drawMedia(c){
  c.mediaRow.replaceChildren(...c.media.map(item=>{
    const el=node(item.kind==='video'?'video':'img','thumb')
    el.src=item.url
    return row(el,hint('第 '+item.offset+' 字后'),button('移除',()=>{
      c.media.splice(c.media.indexOf(item),1)
      if(item.file)URL.revokeObjectURL(item.url)
      drawMedia(c)
    }))
  }))
}
function attachment(a,c){
  if(!a.url)return hint('附件暂不可用')
  if(a.kind==='image') {
    const img=node('img','picture')
    img.alt='聊天图片'
    cachedImage(a.url).then(src=>{img.src=src;img.onload=()=>{const f=c.feed;if(f.scrollHeight-f.scrollTop-f.clientHeight<250)f.scrollTop=f.scrollHeight}}).catch(()=>img.alt='图片加载失败')
    const view=button(img,()=>{
      const full=node('img','full');full.src=img.src
      panel('聊天图片',full,row(button('复制图片',async()=>{await native('copy',{data:full.src.split(',')[1]});show('已复制')}),
        button('收藏至表情',async()=>{await post('attachments/stickers',{attachmentId:a.id});show('已收藏')})))
    },'picture-button')
    return view
  }
  return button(a.kind==='video'?'▶ 播放视频':'▶ 语音 · '+Math.ceil((a.durationMs||0)/1000)+' 秒',async()=>{
    const result=await binary(a.url)
    const player=node(a.kind==='video'?'video':'audio','full')
    player.controls=true;player.src=result.src
    panel(a.kind==='video'?'聊天视频':'聊天语音',player)
    player.play().catch(()=>show('请点击播放或检查当前媒体格式。'))
  })
}
async function stickers(c,page=0){
  const list=(await api('attachments/stickers')).stickers
  const grid=node('div','stickers')
  for(const item of list.slice(page*20,page*20+20)){
    const pic=node('img','sticker')
    pic.alt='收藏表情'
    cachedImage(item.url).then(src=>pic.src=src).catch(()=>pic.alt='无法加载')
    grid.append(box(button(pic,async()=>{
      if(c.media.length>=8)throw Error('每条消息最多 8 个附件')
      c.media.push({stickerId:item.id,url:await cachedImage(item.url),kind:'image',offset:c.editor.selectionStart})
      closePanel();drawMedia(c);c.editor.focus()
    }),button('移除',async()=>{await del('attachments/stickers/'+item.id);await stickers(c)},'link')))
  }
  panel('我的表情',row(button('添加表情',()=>chooseFiles(c,true)),page>0&&button('上一页',()=>stickers(c,page-1)),list.length>20*(page+1)&&button('下一页',()=>stickers(c,page+1))),!list.length&&hint('还没有收藏表情，可以先添加一张图片。'),grid)
}
async function fishStickers(priv,before=''){
  const path='whales/stickers'
  const data=await api(path+'?scope='+(priv?'private':'all')+(before?'&before='+before:''))
  const items=data.stickers.map(item=>{
    const label=input(item.label)
    const img=node('img','sticker')
    cachedImage(item.url).then(src=>img.src=src).catch(()=>img.alt='无法加载')
    return row(img,field(item.scope||'标注',label),button('保存',async()=>{await put(path+'/'+item.id,{label:label.value});show('标注已保存')}),
      button('移除',async()=>{await del(path+'/'+item.id);await fishStickers(priv,before)}))
  })
  panel(priv?'私聊表情包':'鲸鱼的表情包',!items.length&&hint('暂无收藏'),...items,!!before&&button('返回首页',()=>fishStickers(priv)),!!data.next&&button('下一页',()=>fishStickers(priv,data.next)))
}
// AVAudioRecorder may include metadata chunks. The service accepts canonical 44-byte PCM headers.
function wave(data){
  const bytes=Uint8Array.from(atob(data),x=>x.charCodeAt(0)), view=new DataView(bytes.buffer)
  const tag=i=>String.fromCharCode(...bytes.slice(i,i+4))
  let format,pcm
  for(let i=12;i+8<=bytes.length;){
    const size=view.getUint32(i+4,true)
    if(tag(i)==='fmt ')format=bytes.slice(i+8,i+24)
    if(tag(i)==='data'){pcm=bytes.slice(i+8,i+8+size);break}
    i+=8+size+(size%2)
  }
  if(!format||!pcm||pcm.length<16000)throw Error('请至少录制半秒语音。')
  const size=Math.min(1920000,pcm.length)
  const header=new Uint8Array(44),h=new DataView(header.buffer)
  const write=(s,i)=>header.set(new TextEncoder().encode(s),i)
  write('RIFF',0);h.setUint32(4,size+36,true);write('WAVEfmt ',8);h.setUint32(16,16,true);header.set(format,20);write('data',36);h.setUint32(40,size,true)
  return new Blob([header,pcm.slice(0,size)],{type:'audio/wav'})
}
async function voice(c){
  if(c.recording||current!==c)return
  await native('record')
  c.recording=true
  const text=hint('录制中… 0 / 60 秒')
  panel('录制语音',text,primary('结束录音',()=>stopVoice(c)))
  const start=Date.now()
  c.timer=setInterval(()=>{
    const s=Math.floor((Date.now()-start)/1000)
    text.textContent='录制中… '+s+' / 60 秒'
    if(s>=60)stopVoice(c).catch(problem)
  },300)
}
async function stopVoice(c,cancel=false){
  if(!c.recording)return
  clearInterval(c.timer);c.recording=false
  const raw=await native('endRecord')
  if(cancel||!dialog.open||c!==current)return
  const encoded=await fileData(wave(raw))
  const player=node('audio','full')
  player.src='data:audio/wav;base64,'+encoded;player.controls=true
  panel('试听语音',player,row(button('重新录音',()=>voice(c)),primary('发送语音',()=>{closePanel();return send(c,encoded)})))
}
dialog.addEventListener('close',()=>{if(current?.recording)stopVoice(current,true).catch(problem)})
