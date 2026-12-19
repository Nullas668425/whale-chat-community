async function native(op,data={}){
  const response = await window.webkit.messageHandlers.whale.postMessage({op,...data})
  if(response.failure)throw Error(response.failure)
  return response.result
}
;(async()=>{
const state=await native('init')
if(state.test) {
  try{
    const result=await native('api',{path:'/api/status'})
    if(!result.bootstrapRequired)throw Error('unexpected test database')
    document.querySelector('main').textContent='鲸语湾 · 本机服务已连接'
    await native('check')
  }catch(e){await native('check',{error:e.message})}
}
})()
