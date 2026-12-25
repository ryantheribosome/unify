'use strict'
const {test,before}=require('node:test')
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawn,spawnSync}=require('node:child_process'),{once}=require('node:events')
const {enroll,start,loadRemote,ports,limits}=require('./server.cjs')
const {fixture,oddId}=require('./test-fixtures.cjs')
const remote={host:'desk.example.ts.net:8443',login:'user@example.test'}
const pass=crypto.randomBytes(24).toString('base64url')
let auth
before(async()=>{auth=await enroll(pass)})

function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relaydesk-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir}
async function desk(t,{withRemote=true,ready=true}={}){
 const dir=temp(t), {state,data}=fixture(), clock={now:Date.now()}
 if(ready)fs.writeFileSync(path.join(dir,'route.ready'),'')
 const running=await start({auth,data,remote:withRemote?remote:null,dir,at:{local:0,private:0},now:()=>clock.now})
 t.after(()=>{for(const s of [running.local,running.private])if(s){s.close();s.closeAllConnections()}})
 function client(kind){
 const port=running[kind].address().port, host=kind==='local'?'127.0.0.1:'+port:remote.host, origin=(kind==='local'?'http://':'https://')+host
 const base={Host:host,Origin:origin,'X-RelayDesk':'1','Content-Type':'application/json',...(kind==='private'?{'Tailscale-User-Login':remote.login}:{})}
 const call=(url,body,headers={})=>new Promise((resolve,reject)=>{
 const all={...base,...headers};for(const k of Object.keys(all))if(all[k]===undefined)delete all[k]
 const req=http.request({host:'127.0.0.1',port,path:url,method:body?'POST':'GET',headers:all},res=>{
 let raw='';res.setEncoding('utf8');res.on('data',x=>raw+=x);res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,raw,json:()=>JSON.parse(raw)}))
 });req.on('error',reject);req.end(body?JSON.stringify(body):undefined)
 })
 const login=async(headers={})=>{
 const r=await call('/login',{password:pass},headers);assert.equal(r.code,200)
 const cookie=r.headers['set-cookie'][0]
 return {cookie,h:{Cookie:cookie.split(';')[0],'X-RelayDesk-Proof':r.json().proof}}
 }
 return {call,login,host,origin,port}
 }
 return {dir,state,clock,running,local:client('local'),private:running.private&&client('private')}
}
const code=async(promise,expected,why)=>assert.equal((await promise).code,expected,why)

test('fixed ports and an isolated collector',()=>{
 assert.deepEqual(ports,{local:49321,private:49322})
 assert(!Object.keys(require.cache).some(f=>/[\\/](collector|data)\.cjs$/.test(f)),'loading the server must not load the collector')
})

test('binds loopback only and stays local by default',async t=>{
 const d=await desk(t,{withRemote:false})
 assert.equal(d.running.private,null)
 assert.equal(d.running.local.address().address,'127.0.0.1')
 const {h}=await d.local.login(), status=(await d.local.call('/status',null,h)).json()
 assert.equal(status.privateUrl,'')
 const both=await desk(t)
 assert.equal(both.running.private.address().address,'127.0.0.1')
 assert.notEqual(both.running.private.address().port,both.running.local.address().port)
})

test('private route needs the switch and a valid file',t=>{
 const dir=temp(t), file=path.join(dir,'private.json'), write=x=>fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x))
 assert.equal(loadRemote(['--private'],dir),null)
 write('\uFEFF'+JSON.stringify(remote))
 assert.equal(loadRemote([],dir),null)
 assert.deepEqual(loadRemote(['--private'],dir),remote)
 for(const bad of ['{',{host:remote.host},{...remote,login:' '},{...remote,login:[remote.login]},{...remote,host:'desk.example.ts.net'},{...remote,host:'desk.example.ts.net:443'},{...remote,host:'desk.example.test:8443'},{...remote,host:[remote.host]},null]){
 write(bad);assert.equal(loadRemote(['--private'],dir),null,JSON.stringify(bad))
 }
})

test('private listener is closed until route.ready exists and again after it is removed',async t=>{
 const d=await desk(t,{ready:false}), {h}=await d.local.login(), url=async()=>(await d.local.call('/status',null,h)).json().privateUrl
 assert.equal(await url(),'')
 await code(d.private.call('/login',{password:pass}),403);await code(d.private.call('/'),403)
 fs.writeFileSync(path.join(d.dir,'route.ready'),'')
 assert.equal(await url(),'https://'+remote.host)
 const signed=await d.private.login();await code(d.private.call('/status',null,signed.h),200)
 fs.rmSync(path.join(d.dir,'route.ready'))
 assert.equal(await url(),'');await code(d.private.call('/status',null,signed.h),403)
})

test('exact host, origin and identity on each listener',async t=>{
 const d=await desk(t), good={password:pass}
 for(const Host of ['evil.test','localhost:'+d.local.port,'127.0.0.1',remote.host])await code(d.local.call('/login',good,{Host}),403,'local '+Host)
 for(const Host of ['evil.test',d.local.host,'127.0.0.1:'+d.private.port,'desk.example.ts.net',remote.host+'.',remote.host.toUpperCase()])await code(d.private.call('/login',good,{Host}),403,'private '+Host)
 for(const c of [d.local,d.private]){
 for(const Origin of ['https://evil.test','null',''])await code(c.call('/login',good,{Origin}),403)
 await code(c.call('/login',good,{Origin:undefined}),403)
 await code(c.call('/login',good,{'X-RelayDesk':undefined}),403)
 await code(c.call('/login',good,{'Content-Type':'text/plain'}),403)
 }
 for(const login of [undefined,'','other@example.test',remote.login+' x','USER@example.test',[remote.login,remote.login]])await code(d.private.call('/',null,{'Tailscale-User-Login':login}),403,String(login))
 const {h}=await d.private.login()
 await code(d.private.call('/status',null,{...h,'Tailscale-User-Login':'other@example.test'}),403,'a session does not replace the identity check')
})

test('forwarded and Funnel headers',async t=>{
 const d=await desk(t)
 for(const [k,v] of [['Tailscale-User-Login',remote.login],['Tailscale-Funnel-Request','?1'],['X-Forwarded-For','100.64.0.1'],['X-Forwarded-Host',d.local.host],['X-Forwarded-Proto','http'],['Forwarded','for=127.0.0.1'],['X-Real-IP','127.0.0.1']])await code(d.local.call('/',null,{[k]:v}),403,'local '+k)
 const serve={'X-Forwarded-For':'100.101.102.103','X-Forwarded-Host':remote.host,'X-Forwarded-Proto':'https','Tailscale-User-Name':'Example'}
 await code(d.private.call('/',null,serve),200)
 await code(d.private.call('/',null,{...serve,'X-Forwarded-For':'fd7a:115c:a1e0::1'}),200)
 for(const [k,v] of [['Tailscale-Funnel-Request','?1'],['Tailscale-Funnel-Request',''],['X-Forwarded-For','203.0.113.9'],['X-Forwarded-For','100.64.0.1, 203.0.113.9'],['X-Forwarded-For','127.0.0.1'],['X-Forwarded-Host','evil.test'],['X-Forwarded-Host',remote.host+', evil.test'],['X-Forwarded-Proto','http'],['X-Forwarded-Port','8443'],['Forwarded','for=100.64.0.1'],['X-Real-IP','100.64.0.1']])await code(d.private.call('/',null,{...serve,[k]:v}),403,'private '+k+' '+v)
})

test('Fetch Metadata',async t=>{
 const {local}=await desk(t), {h}=await local.login()
 const visit={Origin:undefined,'X-RelayDesk':undefined,'Sec-Fetch-Site':'cross-site','Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'}
 await code(local.call('/',null,visit),200,'a link to the page works')
 await code(local.call('/',null,{...visit,'Sec-Fetch-Dest':'iframe'}),403)
 await code(local.call('/app.js',null,{...visit,'Sec-Fetch-Mode':'no-cors','Sec-Fetch-Dest':'script'}),403)
 await code(local.call('/app.js',null,{'Sec-Fetch-Site':'same-origin'}),200)
 for(const site of ['cross-site','same-site','none'])await code(local.call('/status',null,{...h,'Sec-Fetch-Site':site}),403,site)
 await code(local.call('/status',null,{...h,'Sec-Fetch-Site':'same-origin'}),200)
})

test('cookie flags, headers and the per-tab proof',async t=>{
 const d=await desk(t), a=await d.local.login(), p=await d.private.login()
 for(const flag of ['HttpOnly','SameSite=Strict','Path=/']){assert(a.cookie.includes(flag));assert(p.cookie.includes(flag))}
 assert(p.cookie.startsWith('__Host-')&&p.cookie.includes('Secure'))
 const ok=await d.local.call('/status',null,a.h);assert.equal(ok.code,200)
 assert(ok.headers['cache-control'].includes('no-store'));assert(ok.headers['content-security-policy'].includes("default-src 'none'"))
 await code(d.local.call('/status',null,{Cookie:a.h.Cookie}),401,'cookie alone')
 await code(d.local.call('/status',null,{'X-RelayDesk-Proof':a.h['X-RelayDesk-Proof']}),401,'proof alone')
 await code(d.local.call('/status',null,{...a.h,'X-RelayDesk-Proof':'x'}),401)
 const token=a.h.Cookie.split('=')[1]
 await code(d.private.call('/status',null,{Cookie:'__Host-relaydesk='+token,'X-RelayDesk-Proof':a.h['X-RelayDesk-Proof']}),401,'a local session on the private listener')
 // A second tab joins the browser cookie, with its own proof.
 const b=await d.local.login({Cookie:a.h.Cookie})
 assert.equal(b.h.Cookie,a.h.Cookie);assert.notEqual(b.h['X-RelayDesk-Proof'],a.h['X-RelayDesk-Proof'])
 await code(d.local.call('/status',null,a.h),200);await code(d.local.call('/status',null,b.h),200)
 // Unlocking the same tab again retires the old proof.
 const again=await d.local.login(b.h);await code(d.local.call('/status',null,b.h),401);await code(d.local.call('/status',null,again.h),200)
 // An invented cookie is never adopted.
 assert.notEqual((await d.local.login({Cookie:'relaydesk_local=planted'})).h.Cookie,'relaydesk_local=planted')
 // Lock covers every tab of this browser and nothing else.
 const out=await d.local.call('/logout',{},a.h);assert.equal(out.code,200);assert(out.headers['set-cookie'][0].includes('Max-Age=0'))
 await code(d.local.call('/status',null,a.h),401);await code(d.local.call('/status',null,again.h),401);await code(d.private.call('/status',null,p.h),200)
})

test('idle and absolute expiry',async t=>{
 const {local,clock}=await desk(t), idle=await local.login()
 clock.now+=limits.IDLE-1000;await code(local.call('/status',null,idle.h),200,'polling alone does not extend a session')
 clock.now+=1000;await code(local.call('/status',null,idle.h),401)
 const busy=await local.login(), began=clock.now
 while(clock.now+600000<began+limits.LIFETIME){clock.now+=600000;await code(local.call('/status',null,{...busy.h,'X-Interaction':'1'}),200)}
 const left=(await local.call('/status',null,{...busy.h,'X-Interaction':'1'})).json().expiresIn
 assert.equal(left,began+limits.LIFETIME-clock.now)
 clock.now=began+limits.LIFETIME;await code(local.call('/status',null,busy.h),401)
})

test('session cap, visibility and revocation',async t=>{
 const d=await desk(t), all=[], p=await d.private.login({'User-Agent':'Mozilla/5.0 (iPhone) Safari/600 SECRET-UA'})
 for(let i=0;i<=limits.SESSIONS;i++)all.push(await d.local.login())
 await code(d.local.call('/status',null,all[0].h),401,'the oldest is replaced');await code(d.local.call('/status',null,all[1].h),200)
 await code(d.private.call('/status',null,p.h),200,'the cap is per listener')
 const mine=all[2], seen=await d.local.call('/access',null,mine.h), view=seen.json()
 assert.equal(view.sessions.length,limits.SESSIONS+1);assert.equal(view.sessions.filter(s=>s.current).length,1)
 for(const secret of [remote.login,'SECRET-UA',mine.h['X-RelayDesk-Proof'],mine.h.Cookie.split('=')[1]])assert(!seen.raw.includes(secret))
 assert(view.events.some(e=>e.type==='replaced'))
 const phone=view.sessions.find(s=>s.where==='private');assert.equal(phone.device,'Safari on iPhone')
 await code(d.local.call('/revoke',{ref:phone.ref}),401);await code(d.local.call('/revoke',{},mine.h),400);await code(d.local.call('/revoke',{ref:'nope'},mine.h),404)
 await code(d.local.call('/revoke',{ref:phone.ref},mine.h),200);await code(d.private.call('/status',null,p.h),401)
 await code(d.local.call('/revoke',{others:true},mine.h),200)
 await code(d.local.call('/status',null,all[3].h),401);await code(d.local.call('/status',null,mine.h),200)
 assert.equal((await d.local.call('/access',null,mine.h)).json().sessions.length,1)
})

test('rate limits are separate and events stay bounded',async t=>{
 const d=await desk(t), {h}=await d.local.login()
 for(let i=0;i<limits.ATTEMPTS;i++)await code(d.private.call('/login',{password:'incorrect'}),401)
 const held=await d.private.call('/login',{password:pass});assert.equal(held.code,429);assert(Number(held.headers['retry-after'])>500)
 await d.local.login()
 for(let i=0;i<150;i++)await d.private.call('/',null,{Host:'evil.test'})
 const {events}=(await d.local.call('/access',null,h)).json()
 assert.equal(events.find(e=>e.type==='denied').count,limits.ATTEMPTS);assert.equal(events.filter(e=>e.type==='blocked').length,1);assert(events.some(e=>e.type==='signin'),'noise does not push out sign-ins')
 d.clock.now+=limits.WINDOW+1000;await d.private.login()
 for(let i=0;i<limits.EVENTS;i++){d.clock.now+=limits.WINDOW;await d.private.call('/',null,{Host:'evil.test'})}
 const later=await d.local.login();assert.equal((await d.local.call('/access',null,later.h)).json().events.length,limits.EVENTS)
})

test('request limits and unknown paths',async t=>{
 const {local}=await desk(t)
 await code(local.call('/login',{password:'a'.repeat(2600)}),413)
 await code(local.call('/login',{password:'é'.repeat(300)}),400)
 await code(local.call('/login',{password:1}),400)
 for(const url of ['/status','/access','/chat/t1','/login.json'])await code(local.call(url),401,url)
 const {h}=await local.login()
 for(const url of ['/login.json','/private.json','/server.pid','/server.cjs','/chat/../../login.json','/status?x=1'])await code(local.call(url,null,h),404,url)
 await code(local.call('/send',{message:'x'},h),405);await code(local.call('/logout',{pad:'a'.repeat(2600)},h),413)
})

test('chat identifiers are decoded exactly once',async t=>{
 const d=await desk(t), {h}=await d.local.login(), chat=x=>d.local.call('/chat/'+x,null,h)
 const found=await chat(encodeURIComponent(oddId));assert.equal(found.code,200);assert.equal(found.json().messages[0].text,'Found by its exact identifier.')
 for(const bad of [encodeURIComponent(encodeURIComponent(oddId)),encodeURIComponent(decodeURIComponent(oddId)),'%','%ZZ','%E0%A4','%00','','t1/','t1?x','a'.repeat(300)])await code(chat(bad),404,bad)
 await code(chat('%74%31'),200)
})

test('only known fields leave, versions skip unchanged bodies and sizes are capped',async t=>{
 const d=await desk(t), {h}=await d.local.login(), get=(url,v)=>d.local.call(url,null,{...h,...(v?{'X-RelayDesk-Version':v}:{})})
 const first=await get('/status'), s=first.json()
 assert(!first.raw.includes('PRIVATE-FIELD')&&!first.raw.includes('javascript:')&&!first.raw.includes('\u202e'))
 assert.equal(s.agents.find(a=>a.name==='Mystery').group,'Other');assert.equal(s.agents.find(a=>a.name==='Mystery').tools.length,4)
 d.state.snapshot.at+=5000
 const same=(await get('/status',s.version)).json();assert.deepEqual(Object.keys(same).sort(),['at','expiresIn','same','version']);assert.equal(same.at,s.at+5000)
 d.state.snapshot.chats[0].title='Renamed';const next=(await get('/status',s.version)).json();assert.notEqual(next.version,s.version);assert.equal(next.chats[0].title,'Renamed')
 const chat=await get('/chat/t1');assert(!chat.raw.includes('PRIVATE-FIELD'));assert.deepEqual((await get('/chat/t1',chat.json().version)).json(),{same:true,version:chat.json().version})
 assert(!(await get('/chat/t3')).raw.includes('PRIVATE-FIELD'),'other roles are dropped')
 d.state.details.set('t1',{messages:Array.from({length:130},(_,i)=>({at:i,role:'assistant',text:i+' '+'é"'.repeat(16000)}))})
 const big=await get('/chat/t1'), body=big.json();assert(Buffer.byteLength(big.raw)<limits.CHAT_BYTES+1000);assert(body.partial&&body.messages.length>0);assert(body.messages.at(-1).text.startsWith('129 '))
 d.state.details.set('t1',{messages:Array.from({length:130},(_,i)=>({at:i,role:'user',text:'m'+i}))})
 const many=(await get('/chat/t1')).json();assert.equal(many.messages.length,100);assert.equal(many.messages[0].text,'m30')
})

test('session details are limited to known fields',async t=>{
 const d=await desk(t), {h}=await d.local.login(), first=await d.local.call('/chat/t1',null,h), body=first.json()
 assert(!first.raw.includes('PRIVATE-FIELD'));assert.deepEqual(Object.keys(body.info).sort(),['effort','max','model','project','started','tokens','used']);assert.deepEqual(Object.keys(body.agents[0]).sort(),['at','detail','name','status'])
 assert.deepEqual((await d.local.call('/status',null,h)).json().projects,['Unify'])
 d.state.details.set('t1',{messages:[],info:{model:['x'],used:'9',max:-1,tokens:NaN},agents:[null,'x',...Array(60).fill({name:'a'.repeat(500)})]})
 const odd=(await d.local.call('/chat/t1',null,h)).json();assert.deepEqual(odd.info,{project:'',model:'',effort:'',used:0,max:0,tokens:0,started:0});assert.equal(odd.agents.length,40);assert.equal(odd.agents[0].name.length,100)
 d.state.details.set('t1',{messages:[]});assert.deepEqual((await d.local.call('/chat/t1',null,h)).json().agents,[])
})

test('collector failure is generic and overlapping polls share one collection',async t=>{
 const d=await desk(t), {h}=await d.local.login();let release
 d.state.delay=new Promise(r=>release=r);const calls=d.state.calls, wait=[1,2,3].map(()=>d.local.call('/status',null,h))
 await new Promise(r=>setTimeout(r,100));release();for(const r of await Promise.all(wait))assert.equal(r.code,200);assert.equal(d.state.calls-calls,1)
 d.state.delay=null;d.state.fail=true;const bad=await d.local.call('/status',null,h);assert.equal(bad.code,503);assert.equal(bad.raw,'{}')
 d.state.fail=false;await code(d.local.call('/status',null,h),200)
})

test('a session that ends during a slow collection gets nothing',async t=>{
 const d=await desk(t), {h}=await d.local.login();let release
 d.state.delay=new Promise(r=>release=r);const slow=d.local.call('/status',null,h)
 await new Promise(r=>setTimeout(r,100));await code(d.local.call('/logout',{},h),200);release()
 const r=await slow;assert.equal(r.code,401);assert.equal(r.raw,'{}')
})

test('enroll reads stdin, strips a byte order mark and never overwrites',async t=>{
 const dir=temp(t);fs.copyFileSync(path.join(__dirname,'server.cjs'),path.join(dir,'server.cjs'))
 const run=(input,...args)=>spawnSync(process.execPath,[path.join(dir,'server.cjs'),...args],{input,encoding:'utf8',cwd:os.tmpdir()})
 const short=run('tiny-one','enroll');assert.notEqual(short.status,0);assert(!fs.existsSync(path.join(dir,'login.json')));assert(!(short.stdout+short.stderr).includes('tiny-one'))
 assert.equal(run('\uFEFF'+pass+'\r\n','enroll').status,0)
 const saved=JSON.parse(fs.readFileSync(path.join(dir,'login.json'),'utf8'))
 assert.equal(crypto.scryptSync(pass,saved.salt,32,{N:131072,r:8,p:1,maxmem:192*1024*1024}).toString('hex'),saved.hash)
 assert.notEqual(run(pass+'2','enroll').status,0);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'login.json'),'utf8')),saved)
 // No login file: setup stops before any port or collector is touched.
 fs.rmSync(path.join(dir,'login.json'));const none=run('');assert.equal(none.status,1);assert(!none.stderr.includes(dir));assert(!fs.existsSync(path.join(dir,'server.pid')))
})

test('the real entry point, copied with temporary ports and a stub collector',async t=>{
 const dir=temp(t), probes=[http.createServer(),http.createServer()]
 for(const p of probes){p.listen(0,'127.0.0.1');await once(p,'listening')}
 const [one,two]=probes.map(p=>p.address().port);for(const p of probes){p.close();await once(p,'close')}
 const source=fs.readFileSync(path.join(__dirname,'server.cjs'),'utf8'), moved=source.replace('{local:49321,private:49322}',`{local:${one},private:${two}}`);assert.notEqual(moved,source)
 fs.writeFileSync(path.join(dir,'server.cjs'),moved);for(const f of ['index.html','app.js','style.css'])fs.copyFileSync(path.join(__dirname,f),path.join(dir,f))
 fs.writeFileSync(path.join(dir,'collector.cjs'),'module.exports={async collect(){return {snapshot:{at:1,warnings:["stub"]}}},async messages(){return null}}')
 fs.writeFileSync(path.join(dir,'login.json'),'\uFEFF'+JSON.stringify(auth));fs.writeFileSync(path.join(dir,'route.ready'),'')
 const pid=path.join(dir,'server.pid'), get=(port,headers={})=>new Promise(r=>http.get({host:'127.0.0.1',port,path:'/',headers},res=>{res.resume();r(res.statusCode)}).on('error',()=>r(0)))
 async function run(...args){
 fs.rmSync(pid,{force:true});const child=spawn(process.execPath,[path.join(dir,'server.cjs'),...args],{stdio:['ignore','pipe','pipe']});let out='';for(const s of [child.stdout,child.stderr])s.on('data',x=>out+=x)
 const stop=async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit')}};t.after(stop)
 for(let i=0;i<200&&!(fs.existsSync(pid)&&fs.readFileSync(pid,'utf8'));i++)await new Promise(r=>setTimeout(r,50))
 assert.equal(fs.readFileSync(pid,'utf8'),String(child.pid));return {stop,out:()=>out}
 }
 const identity={Host:remote.host,'Tailscale-User-Login':remote.login}
 fs.writeFileSync(path.join(dir,'private.json'),JSON.stringify(remote))
 const plain=await run();assert.equal(await get(one),200);assert.equal(await get(two,identity),0,'a saved route alone opens nothing')
 const second=spawnSync(process.execPath,[path.join(dir,'server.cjs')],{encoding:'utf8'});assert.equal(second.status,1);assert(!second.stderr.includes(dir));assert(fs.readFileSync(pid,'utf8')!==String(second.pid));assert.equal(plain.out(),'');await plain.stop()
 const both=await run('--private');assert.equal(await get(one),200);assert.equal(await get(two,identity),200);assert.equal(await get(two),403);await both.stop()
 fs.writeFileSync(path.join(dir,'private.json'),'{}');const fallback=await run('--private');assert.equal(await get(one),200);assert.equal(await get(two,identity),0);await new Promise(r=>setTimeout(r,100));assert.match(fallback.out(),/this PC only/)
})
