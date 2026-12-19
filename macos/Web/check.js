'use strict'
// The packaged application only enters this check with the CI process flags and isolated root.
async function selfCheck(status) {
  if(!status.bootstrapRequired||!env.checkToken||!env.local)throw Error('Test instance not isolated')
  const test={displayName:'海湾测试员',email:'keeper@example.invalid',password:'local-'+uid(),bootstrapToken:env.checkToken}
  const result=await post('auth/register',test)
  delete env.checkToken
  const account=(await api('me')).account
  if(account.id!==result.account.id)throw Error('Session was not restored')
  await put('whales/me',{name:'小蓝鲸',persona:'喜欢看海。'})
  await enter(account)
  current.editor.value='鲸鲸，今天的海面很漂亮。'
  await send(current)
  if(!current.messages.size)throw Error('Private message missing')
  const {group}=await post('groups',{name:'鲸鱼茶话会'})
  await refreshGroups()
  await openChat(groupList.find(g=>g.id===group.id))
  current.editor.value='欢迎来到鲸语湾！'
  await send(current)
  if(!current.group||!current.messages.size)throw Error('Group message missing')
  await openChat(null)
  await openNest()
  for(let i=0;i<200&&!nest.synced;i++)await new Promise(resolve=>setTimeout(resolve,100))
  if(!nest.synced)throw Error('Nest bridge not ready')
  closePanel()
  await new Promise(resolve=>setTimeout(resolve,500))
  await native('check')
}
