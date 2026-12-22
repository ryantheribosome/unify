'use strict'
const $=id=>document.getElementById(id)
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el}
const button=(text,fn,cls)=>{const el=node('button',text,cls);el.type='button';el.onclick=fn;return el}
const date=t=>t?new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Time unavailable'
const fmt=new Intl.NumberFormat()
let snap,tab='Chats',selected='',filter='',active=true,last=Date.now(),generation=0,expiry,signature='',inflight=false
const view=$('view')
for(const name of ['keydown','pointerdown','touchstart','wheel'])document.addEventListener(name,()=>{active=true;last=Date.now()},{passive:true})
function clear(message=''){
 generation++;snap=null;selected='';filter='';signature='';tab='Chats'
 clearTimeout(expiry)
 $('password').value='';$('notice').textContent=message
 $('desk').hidden=$('lock').hidden=true;$('gate').hidden=false
 view.replaceChildren()
 for(const id of ['warnings','fresh','route'])$(id).textContent=''
}
async function request(path,body){
 const headers={'X-RelayDesk':'1'}
 const options={headers,cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(12000)}
 if(body){options.method='POST';headers['Content-Type']='application/json';options.body=JSON.stringify(body)}
 if(path==='/status'&&active){headers['X-Interaction']='1';active=false}
 const r=await fetch(path,options)
 if(!r.ok)throw Error(String(r.status))
 return r.json()
}
function row(name,detail,side='',fn){
 const box=fn?button('',fn,'row'):node('div','','row')
 const left=node('div');left.append(node('strong',name),node('small',detail))
 const right=node('span',side,'side')
 if(/running|working|active/i.test(side))right.classList.add('active')
 box.append(left,right);return box
}
function lists(){
 const results=$('results');results.replaceChildren()
 const rows=snap.chats.filter(c=>c.title.toLowerCase().includes(filter.toLowerCase()))
 if(!rows.length)results.append(node('p','No matching chats.','note'))
 for(const c of rows)results.append(row(c.title,[c.source,date(c.at),c.status].filter(Boolean).join(' · '),'→',()=>{selected=c.id;signature='';window.scrollTo(0,0);render()}))
}
async function detail(){
 const id=selected,gen=generation,c=snap.chats.find(x=>x.id===id)
 if(!c){selected='';render();return}
 const data=await request('/chat/'+encodeURIComponent(id))
 if(gen!==generation||selected!==id)return
 const sig=JSON.stringify(data)
 if(sig===signature)return
 const first=!signature, bottom=window.scrollY+innerHeight>=document.documentElement.scrollHeight-90
 signature=sig
 const head=node('div','','heading')
 head.append(button('← All chats',()=>switchTo('Chats')))
 if(c.link&&/^https:\/\/app\.t3\.codes\/threads\//.test(c.link)){
 const a=node('a','Reply in T3 ↗');a.href=c.link;a.target='_blank';a.rel='noopener noreferrer';head.append(a)
 }
 view.replaceChildren(head,node('h2',c.title))
 if(data.localNewer)view.append(node('p','Newer messages are visible on this PC. Check the conversation in T3 before replying.','note'))
 if(data.partial)view.append(node('p','Showing the recent part of this chat.','note'))
 if(!data.messages.length)view.append(node('p','No text messages available.','note'))
 for(const m of data.messages){
 const own=m.role==='user',el=node('article','',own?'you':'')
 el.append(node('small',(own?'User':'Assistant')+' · '+date(m.at)),node('p',m.text));view.append(el)
 }
 view.append(button('↑ Back to chat list',()=>switchTo('Chats'),'accent'))
 if(first||bottom)window.scrollTo(0,document.documentElement.scrollHeight)
}
function render(){
 if(!snap)return
 for(const b of document.querySelectorAll('nav button'))b.setAttribute('aria-pressed',b.dataset.tab===tab)
 if(selected){
 if(!signature)view.replaceChildren(node('p','Opening chat…'))
 return detail().catch(error=>{
 if(error.message==='401')return clear('Session expired.')
 if(selected)view.replaceChildren(button('← All chats',()=>switchTo('Chats')),node('p','This chat is unavailable.'))
 })
 }
 if(tab==='Chats'){
 if(!$('results')){
 const search=node('input');search.type='search';search.placeholder='Search chat titles';search.value=filter;search.setAttribute('aria-label','Search chat titles')
 search.oninput=()=>{filter=search.value;lists()}
 const results=node('div');results.id='results'
 view.replaceChildren(node('h2','Conversations'),search,results)
 }
 lists();return
 }
 view.replaceChildren()
 if(tab==='Activity'){
 for(const group of ['Codex','Claude','Subagents']){
 const agents=snap.agents.filter(a=>a.group===group)
 view.append(node('h2',group))
 if(!agents.length)view.append(node('p','No recent records.','note'))
 for(const a of agents){
 const el=row(a.name,a.detail,a.status||'Unknown')
 el.firstChild.append(node('small',[date(a.at),a.tools.join(' · ')].filter(Boolean).join('  /  ')))
 view.append(el)
 }}
 }else{
 view.append(node('h2','Plan limits'),node('p','Last reported by Codex and Claude. These figures can lag behind account activity.','note'))
 if(!snap.limits.length)view.append(node('p','No usage samples available.'))
 for(const x of snap.limits){
 const period=x.minutes===10080?'Weekly':x.minutes/60+' hours',old=x.reset&&Date.now()>=x.reset
 const box=row(x.name+' · '+period,'Reported '+date(x.at),old?'Expired':x.used+'% used')
 if(!old){const bar=node('meter');bar.max=100;bar.value=x.used;bar.setAttribute('aria-label',x.name+' '+period);box.firstChild.append(bar)}
 box.firstChild.append(node('small',(old?'Window ended ':'Resets ')+date(x.reset)))
 view.append(box)
 }
 view.append(node('h2','T3 usage'),node('p','Cached totals across T3 sources, including cached input. These are token counts, not charges.','note'))
 for(const u of snap.usage)view.append(row(u.name,u.from+' — '+u.to+' · Updated '+date(u.at),fmt.format(u.tokens)))
 }
}
function switchTo(name){selected='';tab=name;signature='';window.scrollTo(0,0);render()}
for(const b of document.querySelectorAll('nav button'))b.onclick=()=>switchTo(b.dataset.tab)
async function refresh(){
 if(inflight||document.hidden)return
 const gen=generation;inflight=true
 try{
 const fresh=await request('/status')
 if(gen!==generation)return
 snap=fresh
 $('gate').hidden=true;$('desk').hidden=$('lock').hidden=false
 $('warnings').textContent=snap.warnings.join(' · ')
 $('fresh').textContent='Last checked '+new Date(snap.at).toLocaleTimeString()
 $('route').textContent=snap.privateUrl||'Local access only'
 clearTimeout(expiry);expiry=setTimeout(()=>clear('Session expired.'),Math.max(0,snap.expires-Date.now()))
 await render()
 }catch(e){
 if(gen!==generation)return
 if(e.message==='401')clear(snap?'Session expired.':'')
 else if(!snap)$('notice').textContent='Unable to reach the dashboard.'
 else $('fresh').textContent='Offline · Last checked '+date(snap.at)
 }finally{inflight=false}
}
$('signin').onsubmit=async e=>{
 e.preventDefault();const pw=$('password').value;$('password').value=''
 $('notice').textContent='Checking…'
 try{await request('/login',{password:pw});active=true;last=Date.now();await refresh()}
 catch(e){$('notice').textContent=e.message==='429'?'Too many attempts. Wait 10 minutes.':e.message==='401'?'Incorrect password.':'Unable to sign in.'}
}
$('lock').onclick=async()=>{clear('Locked.');try{await request('/logout',{})}catch{$('notice').textContent='Could not confirm logout. Close this browser and clear site data.'}}
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){$('desk').hidden=true;return}
 if(snap&&(Date.now()-last>=900000||snap.expires<=Date.now()))clear('Session expired.')
 else if(snap)refresh()
})
window.addEventListener('pagehide',()=>clear())
window.addEventListener('pageshow',e=>{if(e.persisted)refresh()})
setInterval(()=>{if(snap&&!document.hidden)refresh()},10000)
refresh()
