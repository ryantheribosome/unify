'use strict'
const assert=require('node:assert/strict'),crypto=require('node:crypto'),{once}=require('node:events')
const {create,enroll,local}=require('./server.cjs')
const data=require('./data.cjs'), http=require('node:http')
const remote={host:'test.network.ts.net:8443',login:'user@example.test'}
const pass=crypto.randomBytes(24).toString('base64url')
let now=Date.now()
async function test(){
 const snapshot=data.collect().snapshot
 assert.equal(snapshot.warnings.length,0)
 assert(snapshot.chats.length&&snapshot.limits.length&&snapshot.agents.length)
 for(const c of snapshot.chats){
 const d=data.messages(c.id)
 assert(d.messages.every(x=>['assistant','user'].includes(x.role)&&Object.keys(x).every(k=>['at','text','role'].includes(k))))
 }
 assert.equal(data.messages('../../credentials'),null)
 assert(!data.clean('token=not-for-output').includes('not-for-output'))
 console.log('Read-only project history, activity and usage passed',snapshot.chats.length,'chats')
 const server=create(await enroll(pass),remote,data,()=>now)
 server.listen(0,'127.0.0.1');await once(server,'listening')
 const port=server.address().port
 const call=(path,body,headers={})=>new Promise((resolve,reject)=>{
 const req=http.request({host:'127.0.0.1',port,path,method:body?'POST':'GET',headers:{Host:remote.host,'X-RelayDesk':'1',Origin:'https://'+remote.host,'Tailscale-User-Login':remote.login,'Content-Type':'application/json',...headers}},res=>{
 let raw='';res.setEncoding('utf8');res.on('data',x=>raw+=x);res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,raw}))
 });req.on('error',reject);req.end(body?JSON.stringify(body):undefined)
 })
 const good={password:pass}
 try{
 assert.equal((await call('/status')).code,401)
 assert.equal((await call('/chat/'+snapshot.chats[0].id)).code,401)
 assert.equal((await call('/login',good,{Host:'evil.test'})).code,403)
 assert.equal((await call('/login',good,{Origin:'https://evil.test'})).code,403)
 assert.equal((await call('/login',good,{'Tailscale-User-Login':''})).code,403)
 assert.equal((await call('/login',good,{'Tailscale-User-Login':'other@example.test'})).code,403)
 assert.equal((await call('/login',good,{'X-RelayDesk':''})).code,403)
 assert.equal((await call('/login',good,{Host:local,Origin:'http://'+local})).code,403)
 assert.equal((await call('/login',{password:'a'.repeat(2600)})).code,413)
 const login=await call('/login',good)
 assert.equal(login.code,200)
 const header=login.headers['set-cookie'][0];for(const key of ['__Host-','Secure','HttpOnly','SameSite=Strict'])assert(header.includes(key))
 const h={Cookie:header.split(';')[0]}
 const status=await call('/status',null,h)
 assert.equal(status.code,200);assert(status.headers['cache-control'].includes('no-store'))
 assert(!status.raw.includes('rollout_path'))
 assert.equal((await call('/chat/'+snapshot.chats[0].id,null,h)).code,200)
 assert.equal((await call('/status',null,{...h,'Tailscale-User-Login':'stranger'})).code,403)
 assert.equal((await call('/login.json',null,h)).code,404)
 assert.equal((await call('/chat/../../login.json',null,h)).code,404)
 assert.equal((await call('/send',{message:'x'},h)).code,405)
 assert.equal((await call('/logout',{},h)).code,200)
 assert.equal((await call('/status',null,h)).code,401)
 const session=async()=>({Cookie:(await call('/login',good)).headers['set-cookie'][0].split(';')[0]})
 const idle=await session();now+=901000;assert.equal((await call('/status',null,idle)).code,401)
 const absolute=await session()
 for(let i=1;i<24;i++){now+=600000;assert.equal((await call('/status',null,{...absolute,'X-Interaction':'1'})).code,200)}
 now+=600000;assert.equal((await call('/status',null,absolute)).code,401)
 for(let i=0;i<6;i++)assert.equal((await call('/login',{password:'incorrect'})).code,401)
 assert.equal((await call('/login',good)).code,429)
 now+=601000;assert.equal((await call('/login',good)).code,200)
 console.log('Session, identity, origin, access boundaries, expiry, lockout and logout passed')
 }finally{server.close()}
}
test().catch(e=>{console.error(e.message.slice(0,120),e.stack.split('\n').filter(l=>l.includes('test.cjs')).slice(-1));process.exitCode=1})
