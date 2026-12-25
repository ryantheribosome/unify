'use strict'
const $=id=>document.getElementById(id)
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el}
const button=(text,fn,cls)=>{const el=node('button',text,cls);el.type='button';el.onclick=fn;return el}
const setText=(id,text)=>{if($(id).textContent!==text)$(id).textContent=text}
const date=t=>t?new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Time unavailable'
const fmt=new Intl.NumberFormat()
const POLL=10000, IDLE=900000, STALE=300000
const view=$('view')
let snap,access,open,tab='Chats',filter='',only='',offline=false,active=true,last=Date.now()
// `generation` moves on every lock, so a reply that started before it can never fill the page again.
let generation=0,abort=new AbortController(),polling=-1,deadline=0,expiry,leaving

// The proof lives only in this tab. The cookie alone does not open anything.
let proof=''
try{proof=sessionStorage.getItem('relaydesk-proof')||''}catch{}
function keepProof(value){
 proof=value
 try{if(value)sessionStorage.setItem('relaydesk-proof',value);else sessionStorage.removeItem('relaydesk-proof')}catch{}
}

for(const name of ['keydown','pointerdown','touchstart','wheel'])document.addEventListener(name,()=>{active=true;last=Date.now()},{passive:true})

function wipe(message=''){
 generation++;abort.abort();abort=new AbortController()
 snap=access=open=undefined;filter=only='';tab='Chats';offline=false;deadline=0
 clearTimeout(expiry)
 $('password').value=''
 $('desk').hidden=$('lock').hidden=true;$('gate').hidden=false
 view.replaceChildren();drawn.clear()
 for(const id of ['warnings','fresh','route'])setText(id,'')
 setText('notice',message);busy(false)
}
function clear(message){keepProof('');wipe(message)}
const busy=on=>{$('unlock').disabled=on}

async function request(path,{body,version,key=proof,signal=abort.signal}={}){
 const headers={'X-RelayDesk':'1'}, options={headers,cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])}
 if(key)headers['X-RelayDesk-Proof']=key
 if(version)headers['X-RelayDesk-Version']=version
 if(body){options.method='POST';headers['Content-Type']='application/json';options.body=JSON.stringify(body)}
 const acted=path==='/status'&&active
 if(acted){headers['X-Interaction']='1';active=false}
 try{
 const r=await fetch(path,options), value=await r.json().catch(()=>undefined)
 if(!r.ok||!value)throw Object.assign(Error('HTTP '+r.status),{status:r.status,retry:value?.retry})
 return value
 }catch(e){if(acted)active=true;throw e}
}
// Any refusal means this tab no longer has access. Returns true when it has been cleared.
function refused(e){
 if(e.status===401)clear('Session expired.')
 else if(e.status===403)clear('Access refused. Check how you opened RelayDesk.')
 else return false
 return true
}

// Draws keyed blocks and touches only the ones that changed, so focus, scroll and selection survive a poll.
const drawn=new Map()
function draw(blocks){
 const seen=new Set(), focus=[...drawn].find(([,d])=>d.el.contains(document.activeElement))?.[0]
 const keys=blocks.map(({key})=>{let k=key;for(let n=1;seen.has(k);n++)k=key+'#'+n;seen.add(k);return k})
 for(const [k,d] of drawn)if(!seen.has(k)){d.el.remove();drawn.delete(k)}
 let at=view.firstChild
 for(const [i,{sig='',make}] of blocks.entries()){
 const k=keys[i];let d=drawn.get(k)
 if(!d||d.sig!==sig){
 const el=make()
 if(d){if(at===d.el)at=el;d.el.replaceWith(el)}
 d={sig,el};drawn.set(k,d)
 }
 if(d.el===at)at=at.nextSibling
 else view.insertBefore(d.el,at)
 }
 if(focus&&!drawn.get(focus)?.el.contains(document.activeElement)){
 const el=drawn.get(focus)?.el;(el?.matches('button,input')?el:el?.querySelector('button,input,a'))?.focus({preventScroll:true})
 }
}
const text=(tag,value,cls)=>({key:tag+value,make:()=>node(tag,value,cls)})
const title=value=>text('h2',value), note=value=>text('p',value,'note')
function rowBlock(key,{name,lines,side='',live=false,open,act,meter}){
 return {key,sig:JSON.stringify([name,lines,side,live,meter,!!act]),make:()=>{
 const box=open?button('',open,'row'):node('div','','row'), left=node('div')
 left.append(node('strong',name),...lines.filter(Boolean).map(x=>node('small',x)))
 if(meter){const bar=node('meter');bar.max=100;bar.value=Math.min(100,meter.value);bar.setAttribute('aria-label',meter.label);left.append(bar)}
 const right=act?button(side,act,'side accent'):node('span',side,'side')
 if(live)right.classList.add('active')
 box.append(left,right);return box
 }}
}

const words={running:'Running',working:'Running',active:'Running',streaming:'Running','in progress':'Running',started:'Running',starting:'Starting',
 pending:'Waiting',queued:'Waiting',waiting:'Waiting',completed:'Completed',complete:'Completed',done:'Completed',succeeded:'Completed',success:'Completed',
 failed:'Failed',error:'Failed',errored:'Failed',stopped:'Stopped',cancelled:'Stopped',canceled:'Stopped',interrupted:'Stopped',aborted:'Stopped',quiet:'Quiet',idle:'Quiet',inactive:'Quiet',activity:'Recent activity'}
// A state is only as good as its last report. An old or disconnected "running" is not shown as running now.
function stateOf({status,at}){
 const raw=String(status||'').replace(/[_-]+/g,' ').trim(), name=words[raw.toLowerCase()]||(raw?raw[0].toUpperCase()+raw.slice(1):'')
 const busyNow=['Running','Starting','Waiting'].includes(name)
 if(busyNow&&(offline||!at||snap.at-at>STALE))return {label:'Last seen '+name.toLowerCase(),live:false}
 return {label:name,live:name==='Running'||name==='Starting'}
}
const period=m=>!m?'Limit':m===10080?'Weekly':m%1440===0?m/1440+(m===1440?' day':' days'):m<60?m+' minutes':Math.round(m/6)/10+(m===60?' hour':' hours')

// Project names only appear once there is more than one to tell apart.
const many=()=>snap.projects.length>1
function projectBlock(){
 return {key:'projects',sig:JSON.stringify([snap.projects,only]),make:()=>{
 const bar=node('div','','chips');bar.setAttribute('role','group');bar.setAttribute('aria-label','Project')
 for(const name of ['',...snap.projects]){const b=button(name||'All',()=>{only=name;render()});b.setAttribute('aria-pressed',String(only===name));bar.append(b)}
 return bar
 }}
}
function chatBlocks(){
 if(!many()||!snap.projects.includes(only))only=''
 const rows=snap.chats.filter(c=>(!only||c.project===only)&&c.title.toLowerCase().includes(filter.trim().toLowerCase()))
 return [title('Conversations'),...(many()?[projectBlock()]:[]),{key:'search',make:()=>{
 const search=node('input');search.type='search';search.placeholder='Search chat titles';search.value=filter;search.setAttribute('aria-label','Search chat titles')
 search.oninput=()=>{filter=search.value;render()};return search
 }},...rows.map(c=>rowBlock('chat:'+c.id,{name:c.title,lines:[[many()&&c.project,c.source,date(c.at),stateOf(c).label].filter(Boolean).join(' · ')],side:'→',open:()=>openChat(c.id)})),
 ...(rows.length?[]:[note(snap.chats.length?'No matching chats.':'No chats yet.')])]
}
// Only what the assistant's own records report. A missing value is left out instead of shown as zero.
function infoBlocks({info,agents}){
 const fact=(name,value,meter)=>value?[rowBlock('fact:'+name,{name,lines:[],side:value,meter})]:[]
 const share=info.max?Math.round(100*info.used/info.max):0
 const blocks=[title('Session info'),...fact('Project',info.project),...fact('Model',[info.model,info.effort].filter(Boolean).join(' · ')),...fact('Started',info.started&&date(info.started)),
 ...fact('Context in use',info.used&&(info.max?fmt.format(info.used)+' of '+fmt.format(info.max)+' ('+share+'%)':fmt.format(info.used)+' tokens'),info.max?{value:share,label:'Context in use'}:undefined),
 ...fact('Total tokens',info.tokens&&fmt.format(info.tokens)),...(info.tokens?[note('A token count, not a charge.')]:[]),title('Subagents')]
 if(!agents.length)blocks.push(note('None recorded for this chat.'))
 for(const a of agents){const s=stateOf(a);blocks.push(rowBlock('sub:'+a.name,{name:a.name,lines:[a.detail,date(a.at)],side:s.label||'Unknown',live:s.live}))}
 return blocks
}
function detailBlocks(){
 const blocks=[{key:'head',sig:JSON.stringify([open.link,!!open.info]),make:()=>{
 const head=node('div','','heading');head.append(button('← All chats',()=>switchTo('Chats')),button(open.info?'Messages':'Session info',()=>{open.info=!open.info;render();scrollTo(0,open.info?0:document.documentElement.scrollHeight)}))
 if(/^https:\/\/app\.t3\.codes\/threads\//.test(open.link||'')){const a=node('a','Reply in T3 ↗');a.href=open.link;a.target='_blank';a.rel='noopener noreferrer';head.append(a)}
 return head
 }},title(open.title)]
 if(open.error)blocks.push(note(open.error))
 const data=open.data
 if(!data)return open.error?blocks:[...blocks,note('Opening chat…')]
 if(open.info)return [...blocks,...infoBlocks(data)]
 if(data.localNewer)blocks.push(note('Showing the T3 conversation. Newer local activity is kept separate.'))
 if(data.partial)blocks.push(note('Showing the recent part of this chat.'))
 if(!data.messages.length)blocks.push(note('No text messages available.'))
 for(const m of data.messages)blocks.push({key:'m:'+m.at+m.role,sig:m.text,make:()=>{
 const own=m.role==='user',el=node('article',undefined,own?'you':'')
 el.append(node('small',(own?'User':'Assistant')+' · '+date(m.at)),node('p',m.text));return el
 }})
 return [...blocks,{key:'back',make:()=>button('↑ Back to chat list',()=>switchTo('Chats'),'accent')}]
}
const groups={Codex:'Codex',Claude:'Claude',Subagents:'Subagents',Other:'Other assistants'}
function activityBlocks(){
 const blocks=[]
 for(const [group,heading] of Object.entries(groups)){
 const agents=snap.agents.filter(a=>a.group===group||(group==='Other'&&!Object.hasOwn(groups,a.group)))
 if(!agents.length&&group==='Other')continue
 blocks.push(title(heading))
 if(!agents.length)blocks.push({...note('No recent records.'),key:'none:'+group})
 for(const a of agents){
 const s=stateOf(a)
 blocks.push(rowBlock('agent:'+[group,a.name,a.detail],{name:a.name,lines:[a.detail,[many()&&a.project,date(a.at),a.tools.join(' · ')].filter(Boolean).join('  /  ')],side:s.label||'Unknown',live:s.live}))
 }}
 return blocks
}
function usageBlocks(){
 const blocks=[title('Plan limits'),note('Last reported by Codex and Claude. These figures can lag behind account activity.')]
 if(!snap.limits.length)blocks.push(note('No usage samples available.'))
 for(const x of snap.limits){
 const name=x.name+' · '+period(x.minutes), old=x.reset&&snap.at>=x.reset
 blocks.push(rowBlock('limit:'+name,{name,lines:['Reported '+date(x.at),x.reset?(old?'Window ended ':'Resets ')+date(x.reset):'Reset time unavailable'],side:old?'Expired':x.used+'% used',meter:old?undefined:{value:x.used,label:name}}))
 }
 blocks.push(title('T3 usage'),note('Cached totals across T3 sources, including cached input. These are token counts, not charges.'))
 if(!snap.usage.length)blocks.push(note('No token totals available.'))
 for(const u of snap.usage)blocks.push(rowBlock('usage:'+u.name,{name:u.name,lines:[u.from+' — '+u.to+' · Updated '+date(u.at)],side:fmt.format(u.tokens)}))
 return blocks
}
const places={local:'This PC',private:'Private address'}
const happened={signin:'Signed in',denied:'Incorrect password',limited:'Sign-in paused after repeated attempts',locked:'Locked',revoked:'Session signed out',expired:'Session expired',replaced:'Oldest session replaced',blocked:'Request blocked'}
function accessBlocks(){
 const blocks=[title('Signed-in sessions'),note('Each browser tab unlocks separately. Sign out anything you do not recognize, then replace the password on the PC.')]
 if(access?.error)blocks.push(note(access.error))
 if(!access?.sessions)return access?.error?blocks:[...blocks,note('Loading…')]
 for(const s of access.sessions)blocks.push(rowBlock('session:'+s.ref,{name:s.device+(s.current?' · This tab':''),lines:[places[s.where]||'',"Signed in "+date(s.created)+' · Last used '+date(s.seen)],side:s.current?'Current':'Sign out',live:s.current,act:s.current?undefined:()=>revoke({ref:s.ref})}))
 if(access.sessions.length>1)blocks.push({key:'others',make:()=>button('Sign out all others',()=>revoke({others:true}),'accent')})
 blocks.push(title('Recent access'),note('Kept in memory on the PC and cleared when RelayDesk restarts.'))
 for(const e of access.events)blocks.push(rowBlock('event:'+e.type+e.where,{name:(happened[e.type]||'Access event')+(e.count>1?' × '+fmt.format(e.count):''),lines:[places[e.where]||''],side:date(e.at)}))
 return blocks
}

function render(){
 if(!snap)return
 for(const b of document.querySelectorAll('nav button'))b.setAttribute('aria-pressed',String(b.dataset.tab===tab))
 setText('warnings',snap.warnings.join(' · '))
 setText('fresh',(offline?'Offline · ':'')+'Last checked '+(offline?date(snap.at):new Date(snap.at).toLocaleTimeString()))
 setText('route',snap.privateUrl||'Local access only')
 draw(open?detailBlocks():{Chats:chatBlocks,Activity:activityBlocks,Usage:usageBlocks,Access:accessBlocks}[tab]())
}
function show(){$('gate').hidden=true;$('lock').hidden=false;$('desk').hidden=document.hidden}

// Both keep what is already on screen when a poll fails. The version goes with the data, so the next poll repairs the page.
async function loadChat(){
 const chat=open,gen=generation
 if(!chat)return
 const first=!chat.data
 try{
 const fresh=await request('/chat/'+encodeURIComponent(chat.id),{version:chat.data?.version})
 if(gen!==generation||open!==chat)return
 if(!fresh.same)chat.data=fresh
 chat.error=''
 }catch(e){
 if(gen!==generation||open!==chat||refused(e))return
 if(e.status===404){chat.data=undefined;chat.error='This chat is no longer available.'}
 else chat.error=chat.data?'Could not refresh this chat. Trying again shortly.':'This chat could not be opened. Trying again shortly.'
 }
 const bottom=scrollY+innerHeight>=document.documentElement.scrollHeight-90
 render()
 if(chat.data&&!chat.info&&(first||bottom))scrollTo(0,document.documentElement.scrollHeight)
}
async function loadAccess(){
 const gen=generation
 try{
 const fresh=await request('/access',{version:access?.version})
 if(gen!==generation)return
 access=fresh.same?{...access,error:''}:fresh
 }catch(e){
 if(gen!==generation||refused(e))return
 access={...access,error:'Could not refresh sessions. Trying again shortly.'}
 }
 render()
}
async function revoke(body){
 const gen=generation;let failed=''
 try{await request('/revoke',{body})}catch(e){
 if(gen!==generation||refused(e))return
 if(e.status!==404)failed='Could not sign out that session. Try again.'
 }
 if(gen!==generation)return
 await loadAccess()
 if(failed&&gen===generation&&access){access={...access,error:failed};render()}
}
function openChat(id){
 const c=snap.chats.find(x=>x.id===id);if(!c)return
 open={id,title:c.title,link:c.link};render();scrollTo(0,0);loadChat()
}
function switchTo(name){open=undefined;tab=name;render();scrollTo(0,0);if(name==='Access')loadAccess()}

function setDeadline(ms){
 deadline=Date.now()+ms;clearTimeout(expiry)
 expiry=setTimeout(()=>clear('Session expired.'),Math.max(0,ms))
}
// Timers pause while a device sleeps, so the clock is checked again before anything is shown.
function lapsed(){
 if(!snap||(Date.now()<deadline&&Date.now()-last<IDLE))return false
 clear('Session expired.');return true
}
async function refresh(){
 if(!proof||document.hidden||polling===generation||lapsed())return
 const gen=polling=generation
 try{
 const fresh=await request('/status',{version:snap?.version})
 if(gen!==generation)return
 snap=fresh.same?{...snap,at:fresh.at}:fresh
 offline=false;setDeadline(fresh.expiresIn)
 const c=open&&snap.chats.find(x=>x.id===open.id)
 if(c)Object.assign(open,{title:c.title,link:c.link})
 setText('notice','');show();render()
 if(open)await loadChat();else if(tab==='Access')await loadAccess()
 }catch(e){
 if(gen!==generation||refused(e))return
 offline=true
 if(snap)render();else setText('notice','Unable to reach the dashboard. Trying again shortly.')
 }finally{if(polling===gen)polling=-1}
}

$('signin').onsubmit=async e=>{
 e.preventDefault()
 const password=$('password').value,gen=generation;$('password').value=''
 setText('notice','Checking…');busy(true)
 try{
 // An unconfirmed logout is settled here: the server replaces the session that this proof names.
 const old=leaving?.key||proof, done=await request('/login',{body:{password},key:old})
 leaving=undefined
 if(gen!==generation){leave(done.proof);return}
 keepProof(done.proof);active=true;last=Date.now();setText('notice','')
 await refresh()
 }catch(e){
 if(gen!==generation)return
 setText('notice',e.status===429?(e.retry>5?'Too many attempts. Wait '+Math.ceil(e.retry/60)+' min.':'Another sign-in is being checked. Try again.')
 :e.status===401?'Incorrect password.':e.status===403?'Access refused. Check how you opened RelayDesk.':'Unable to sign in.')
 }finally{if(gen===generation)busy(false)}
}

// The screen is already clear when this runs. If the server cannot be reached it is told later, until the session would have ended anyway.
async function leave(key){
 const job=leaving={key,until:leaving?.key===key?leaving.until:Date.now()+IDLE}
 try{await request('/logout',{body:{},key,signal:new AbortController().signal})}
 catch(e){
 if(e.status!==401&&leaving===job){if(!snap&&!proof)setText('notice','Locked here. The PC could not confirm it yet. Trying again shortly.');return}
 }
 if(leaving!==job)return
 leaving=undefined
 if(!snap&&!proof)setText('notice','Locked.')
}
$('lock').onclick=()=>{const key=proof;clear('Locked.');if(key)leave(key)}
for(const b of document.querySelectorAll('nav button'))b.onclick=()=>switchTo(b.dataset.tab)
document.addEventListener('visibilitychange',()=>{
 // Hidden first so the app switcher does not keep a readable preview.
 if(document.hidden){$('desk').hidden=true;return}
 if(lapsed())return
 if(snap)show()
 refresh()
})
// Checked rather than assumed: this PC still reaches its own dashboard without a network.
for(const name of ['online','offline'])window.addEventListener(name,()=>refresh())
window.addEventListener('pagehide',()=>wipe())
window.addEventListener('pageshow',e=>{if(e.persisted)refresh()})
setInterval(()=>{
 if(leaving){if(Date.now()<leaving.until)leave(leaving.key);else leaving=undefined}
 refresh()
},POLL)
refresh()
