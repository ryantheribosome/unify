'use strict'
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),net=require('node:net')
const {promisify}=require('node:util')
const loop='127.0.0.1', ports={local:49321,private:49322}
const IDLE=900000, LIFETIME=14400000, WINDOW=600000, ATTEMPTS=6, SESSIONS=6, EVENTS=100, BODY=2048, CHAT_BYTES=512*1024
const random=()=>crypto.randomBytes(32).toString('base64url')
const digest=value=>crypto.createHash('sha256').update(value).digest()
const same=(a,b)=>crypto.timingSafeEqual(a,b)
const versionOf=value=>digest(JSON.stringify(value)).toString('base64url').slice(0,22)
const derive=(password,salt)=>promisify(crypto.scrypt)(password,salt,32,{N:131072,r:8,p:1,maxmem:192*1024*1024})
const readText=file=>fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')
async function enroll(password){
 if(typeof password!=='string'||password.trim().length<16||Buffer.byteLength(password)>512)throw Error('Use at least 16 characters and at most 512 bytes.')
 const salt=random(), hash=(await derive(password,salt)).toString('hex')
 return {salt,hash}
}

// Only these fields ever leave the server, whatever the collector returns.
const list=(value,max)=>Array.isArray(value)?value.filter(x=>x&&typeof x==='object').slice(0,max):[]
const number=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0?n:0
const label=(s,n=200)=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g,' ').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').slice(0,n).toWellFormed():''
const groups=['Codex','Claude','Subagents','Other']
const replyLink=/^https:\/\/app\.t3\.codes\/threads\/[\w-]{1,80}\/[\w.%-]{1,480}$/
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=200&&id.isWellFormed()&&!/[\u0000-\u001f\u007f]/.test(id)
function shapeSnapshot(s){
 return {
 projects:(Array.isArray(s.projects)?s.projects:[]).slice(0,12).map(x=>label(x,48)).filter(Boolean),
 warnings:(Array.isArray(s.warnings)?s.warnings:[]).slice(0,10).map(x=>label(x)).filter(Boolean),
 chats:list(s.chats,200).filter(c=>validId(c.id)).map(c=>({id:c.id,at:number(c.at),title:label(c.title)||'Untitled chat',source:label(c.source,48),project:label(c.project,48),link:replyLink.test(c.link)?c.link:'',status:label(c.status,48)})),
 agents:list(s.agents,200).map(a=>({name:label(a.name,100)||'Unnamed',group:groups.includes(a.group)?a.group:'Other',detail:label(a.detail),project:label(a.project,48),status:label(a.status,48),at:number(a.at),tools:(Array.isArray(a.tools)?a.tools:[]).slice(0,4).map(x=>label(x,48)).filter(Boolean)})),
 limits:list(s.limits,20).map(x=>({name:label(x.name,48),minutes:number(x.minutes),used:number(x.used),reset:number(x.reset),at:number(x.at)})),
 usage:list(s.usage,20).map(x=>({name:label(x.name,48),tokens:number(x.tokens),from:label(x.from,10),to:label(x.to,10),at:number(x.at)}))
 }
}
function shapeChat(d){
 const all=list(d.messages,Infinity).filter(m=>(m.role==='user'||m.role==='assistant')&&typeof m.text==='string'), messages=[]
 let size=0
 for(let i=all.length-1;i>=0&&messages.length<100;i--){
 const text=all[i].text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'')
 const m={at:number(all[i].at),role:all[i].role,text:(text.length>40000?text.slice(0,40000)+' …':text).toWellFormed()}
 size+=Buffer.byteLength(JSON.stringify(m))+1
 if(size>CHAT_BYTES)break
 messages.unshift(m)
 }
 const i=d.info&&typeof d.info==='object'?d.info:{}
 return {messages,partial:!!d.partial||messages.length<all.length,localNewer:!!d.localNewer,
 info:{project:label(i.project,48),model:label(i.model,64),effort:label(i.effort,24),used:number(i.used),max:number(i.max),tokens:number(i.tokens),started:number(i.started)},
 agents:list(d.agents,40).map(a=>({name:label(a.name,100)||'Subagent',detail:label(a.detail),status:label(a.status,48),at:number(a.at)}))}
}

// A coarse name so sessions can be told apart. The raw browser string is never kept.
function device(ua=''){
 const os=/iPhone/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':/Android/.test(ua)?'Android':/Windows/.test(ua)?'Windows':/Mac OS X/.test(ua)?'Mac':/Linux/.test(ua)?'Linux':''
 const app=/Edg/.test(ua)?'Edge':/Firefox|FxiOS/.test(ua)?'Firefox':/Chrome|CriOS/.test(ua)?'Chrome':/Safari/.test(ua)?'Safari':'Browser'
 return os?app+' on '+os:app
}

// Sessions and events are shared by both listeners so either one can show and revoke them. Memory only.
function createState(now=Date.now){
 let records=[], events=[]
 function log(type,where){
 const at=now(), last=events.find(e=>e.type===type&&e.where===where&&at-e.first<WINDOW)
 // Fold what an unauthenticated caller can repeat, so it cannot push real events out.
 if(last&&['denied','limited','blocked'].includes(type)){last.count++;last.at=at;return}
 events.unshift({type,where,at,first:at,count:1});events.length=Math.min(events.length,EVENTS)
 }
 function sweep(){
 const at=now(), dead=records.filter(r=>at>=r.end||at>=r.idle)
 for(const r of dead){records.splice(records.indexOf(r),1);log('expired',r.where)}
 }
 function drop(match,type){
 const gone=records.filter(match);records=records.filter(r=>!gone.includes(r))
 if(type)for(const r of gone)log(type,r.where)
 return gone.length
 }
 return {
 now,log,drop,
 find(where,cookie,proof){
 sweep()
 if(!cookie||!proof)return
 const a=digest(cookie),b=digest(proof)
 return records.find(r=>r.where===where&&same(r.cookie,a)&&same(r.proof,b))
 },
 knows(where,cookie){sweep();if(!cookie)return false;const a=digest(cookie);return records.some(r=>r.where===where&&same(r.cookie,a))},
 alive:record=>{sweep();return records.includes(record)},
 add(where,cookie,proof,name){
 const mine=records.filter(r=>r.where===where)
 if(mine.length>=SESSIONS)drop(r=>r===mine[0],'replaced')
 const at=now()
 records.push({ref:crypto.randomBytes(9).toString('base64url'),where,cookie:digest(cookie),proof:digest(proof),device:name,created:at,seen:at,idle:at+IDLE,end:at+LIFETIME})
 },
 view(record){
 return {
 sessions:records.map(r=>({ref:r.ref,where:r.where,device:r.device,created:r.created,seen:r.seen,current:r===record})).reverse(),
 events:events.map(({type,where,at,count})=>({type,where,at,count}))
 }
 }
 }
}

const files={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']}
const singles=['host','origin','cookie','content-type','content-length','x-relaydesk','x-relaydesk-proof','tailscale-user-login']
const tailnet=new net.BlockList()
tailnet.addSubnet('100.64.0.0',10,'ipv4');tailnet.addSubnet('fd7a:115c:a1e0::',48,'ipv6')
const fromTailnet=ip=>{const kind=net.isIP(ip);return !!kind&&tailnet.check(ip,kind===4?'ipv4':'ipv6')}

/** One listener. `remote` is null for the local one and {host,login} for the private one. */
function create({auth,data,remote=null,state=createState(),privateUrl=()=>''}){
 const where=remote?'private':'local', now=state.now, attempts=[]
 const cookieName=remote?'__Host-relaydesk':'relaydesk_local', cookieFlags='; HttpOnly; SameSite=Strict; Path=/'+(remote?'; Secure':'')
 let busy=false

 function trusted(req,host){
 const h=req.headers
 if(singles.some(k=>req.headersDistinct[k]?.length>1))return false
 if(h.host!==host)return false
 if(h.forwarded!==undefined||h['x-real-ip']!==undefined)return false
 if(!remote)return !Object.keys(h).some(k=>k.startsWith('tailscale-')||k.startsWith('x-forwarded'))
 // The Windows launcher creates route.ready once the private route is verified. Closed until then.
 if(!privateUrl())return false
 if(h['tailscale-funnel-request']!==undefined||h['tailscale-user-login']!==remote.login)return false
 const known={'x-forwarded-for':fromTailnet,'x-forwarded-host':v=>v===host,'x-forwarded-proto':v=>v==='https'}
 return Object.keys(h).every(k=>!k.startsWith('x-forwarded')||known[k]?.(h[k]))
 }
 async function body(req){
 let size=0;const parts=[]
 for await(const chunk of req){size+=chunk.length;if(size>BODY)return;parts.push(chunk)}
 return Buffer.concat(parts).toString('utf8')
 }

 const server=http.createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:8000,keepAliveTimeout:3000},async(req,res)=>{
 res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'")
 res.setHeader('Cache-Control','no-store, private')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('X-Frame-Options','DENY')
 res.setHeader('Cross-Origin-Resource-Policy','same-origin')
 res.setHeader('Cross-Origin-Opener-Policy','same-origin')
 res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()')
 const send=(status,value={},type='application/json')=>{
 if(res.headersSent||res.destroyed)return
 if(!req.complete&&status>=400)res.setHeader('Connection','close')
 res.writeHead(status,{'Content-Type':type+'; charset=utf-8'});res.end(type==='application/json'?JSON.stringify(value):value)
 }
 const refuse=()=>{state.log('blocked',where);send(403)}
 try{
 const h=req.headers,url=req.url,host=remote?remote.host:loop+':'+req.socket.localPort
 if(!trusted(req,host))return refuse()
 const origin=(remote?'https://':'http://')+host, site=h['sec-fetch-site']
 if(h.origin!==undefined&&h.origin!==origin)return refuse()
 if(req.method==='GET'&&Object.hasOwn(files,url)){
 // Another site may link to the page but may not load its parts.
 const opened=url==='/'&&h['sec-fetch-mode']==='navigate'&&h['sec-fetch-dest']==='document'
 if(site&&site!=='same-origin'&&site!=='none'&&!opened)return refuse()
 const [file,mime]=files[url];return send(200,fs.readFileSync(path.join(__dirname,file)),mime)
 }
 if(req.method==='GET'&&url==='/favicon.ico')return send(404)
 if(h['x-relaydesk']!=='1'||(site&&site!=='same-origin'))return refuse()
 const posting=req.method==='POST'
 if(posting&&(h.origin!==origin||h['content-type']!=='application/json'))return refuse()

 const cookie=(h.cookie||'').split(/;\s*/).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1), proof=h['x-relaydesk-proof']
 let session=state.find(where,cookie,proof), input
 const signingIn=posting&&url==='/login'
 if(!session&&!signingIn)return send(401)
 if(!posting&&req.method!=='GET')return send(405)
 if(signingIn){
 const limited=()=>{
 while(attempts.length&&now()-attempts[0]>=WINDOW)attempts.shift()
 if(!busy&&attempts.length<ATTEMPTS)return false
 const retry=attempts.length>=ATTEMPTS?Math.ceil((attempts[0]+WINDOW-now())/1000):2
 if(attempts.length>=ATTEMPTS)state.log('limited',where)
 res.setHeader('Retry-After',retry);send(429,{retry});return true
 }
 if(h['transfer-encoding']||!h['content-length']||Number(h['content-length'])>BODY)return send(413)
 if(limited())return
 const raw=await body(req)
 if(raw===undefined)return send(413)
 let pw
 try{pw=JSON.parse(raw)?.password}catch{return send(400)}
 if(typeof pw!=='string'||Buffer.byteLength(pw)>512)return send(400)
 if(limited())return
 busy=true;attempts.push(now())
 let valid=false
 try{valid=same(await derive(pw,auth.salt),Buffer.from(auth.hash,'hex'))}finally{busy=false}
 if(!valid){state.log('denied',where);return send(401)}
 attempts.length=0
 // Tabs of one browser share its cookie. Each tab still needs its own proof.
 session=state.find(where,cookie,proof)
 if(session)state.drop(r=>r===session)
 const token=session||state.knows(where,cookie)?cookie:random(), ticket=random()
 state.add(where,token,ticket,device(h['user-agent']));state.log('signin',where)
 res.setHeader('Set-Cookie',cookieName+'='+token+cookieFlags)
 return send(200,{ok:true,proof:ticket})
 }
 if(posting){
 if(h['transfer-encoding']||Number(h['content-length']||0)>BODY)return send(413)
 const raw=await body(req)
 if(raw===undefined)return send(413)
 try{input=JSON.parse(raw)}catch{return send(400)}
 if(!input||typeof input!=='object')return send(400)
 if(!state.alive(session))return send(401)
 session.seen=now();session.idle=session.seen+IDLE
 if(url==='/logout'){
 state.drop(r=>r.where===where&&same(r.cookie,session.cookie),'locked')
 res.setHeader('Set-Cookie',cookieName+'=; Max-Age=0'+cookieFlags);return send(200,{ok:true})
 }
 if(url==='/revoke'){
 if(input.others!==true&&typeof input.ref!=='string')return send(400)
 const gone=state.drop(r=>input.others===true?r!==session:r.ref===input.ref,'revoked')
 return gone||input.others?send(200,{ok:true}):send(404)
 }
 return send(405)
 }
 if(h['x-interaction']==='1'){session.seen=now();session.idle=session.seen+IDLE}
 // `extra` holds values that move on every poll, so they stay out of the version.
 const reply=(value,extra=()=>({}))=>{
 if(!state.alive(session))return send(401)
 const version=versionOf(value)
 return send(200,h['x-relaydesk-version']===version?{same:true,version,...extra()}:{...value,version,...extra()})
 }
 if(url==='/status'){
 const {snapshot}=await data.collect(), at=number(snapshot.at)||now()
 return reply({...shapeSnapshot(snapshot),privateUrl:privateUrl()},()=>({at,expiresIn:Math.max(0,Math.min(session.end,session.idle)-now())}))
 }
 if(url==='/access')return reply(state.view(session))
 if(url.startsWith('/chat/')&&url.length<2000){
 const part=url.slice(6);let id
 if(/[/?#]/.test(part))return send(404)
 try{id=decodeURIComponent(part)}catch{return send(404)}
 const detail=validId(id)?await data.messages(id):null
 if(!detail)return state.alive(session)?send(404):send(401)
 return reply(shapeChat(detail))
 }
 return send(404)
 }catch{if(!res.headersSent)send(503);else res.destroy()}
 })
 server.setTimeout(15000,s=>s.destroy())
 server.maxConnections=64
 return server
}

function validRemote(value){
 return !!value&&typeof value==='object'&&typeof value.host==='string'&&/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net:8443$/.test(value.host)
 &&typeof value.login==='string'&&/^[\x21-\x7e]{1,254}$/.test(value.login)
}
/** The private listener needs both the switch and a valid private.json. Anything else stays on this PC. */
function loadRemote(args,dir=__dirname){
 if(!args.includes('--private'))return null
 try{const value=JSON.parse(readText(path.join(dir,'private.json')));return validRemote(value)?{host:value.host,login:value.login}:null}catch{return null}
}
const listen=(server,port)=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,loop,()=>{server.off('error',reject);resolve(server)})})
async function start({auth,data,remote=null,dir=__dirname,at=ports,now=Date.now}){
 const state=createState(now), running={local:null,private:null}
 const privateUrl=()=>running.private&&fs.existsSync(path.join(dir,'route.ready'))?'https://'+remote.host:''
 // Overlapping requests share one collection.
 let pending
 const shared={collect:()=>pending??=Promise.resolve().then(()=>data.collect()).finally(()=>{pending=undefined}),messages:async id=>data.messages(id)}
 running.local=await listen(create({auth,data:shared,state,privateUrl}),at.local)
 if(remote)try{running.private=await listen(create({auth,data:shared,remote,state,privateUrl}),at.private)}catch{}
 return running
}
async function main(){
 const args=process.argv.slice(2), authPath=path.join(__dirname,'login.json')
 if(args[0]==='enroll'){
 const cfg=await enroll(readText(0).replace(/[\r\n]+$/,''))
 fs.writeFileSync(authPath,JSON.stringify(cfg),{flag:'wx',mode:0o600})
 return
 }
 const auth=JSON.parse(readText(authPath))
 if(typeof auth?.salt!=='string'||!auth.salt||!/^[0-9a-f]{64}$/.test(auth.hash))throw Error('Invalid login')
 const remote=loadRemote(args)
 const running=await start({auth,remote,data:require('./collector.cjs')})
 fs.writeFileSync(path.join(__dirname,'server.pid'),String(process.pid))
 if(args.includes('--private')&&!running.private)console.error('Private access is unavailable. RelayDesk is running on this PC only.')
}
if(require.main===module)main().catch(()=>{console.error('RelayDesk could not start. Run the local setup shortcut.');process.exit(1)})
module.exports={create,createState,enroll,start,loadRemote,ports,limits:{IDLE,LIFETIME,WINDOW,ATTEMPTS,SESSIONS,EVENTS,CHAT_BYTES}}
