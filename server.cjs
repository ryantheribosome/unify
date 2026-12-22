'use strict'
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto')
const {promisify}=require('node:util')
const port=49321, loop='127.0.0.1', local=loop+':'+port
const authPath=path.join(__dirname,'login.json'),remotePath=path.join(__dirname,'private.json')
const random=()=>crypto.randomBytes(32).toString('base64url')
const derive=(password,salt)=>promisify(crypto.scrypt)(password,salt,32,{N:131072,r:8,p:1,maxmem:192*1024*1024})
async function enroll(password){
 if(typeof password!=='string'||password.trim().length<16||Buffer.byteLength(password)>512)throw Error('Use at least 16 characters and at most 512 bytes.')
 const salt=random(), hash=(await derive(password,salt)).toString('hex')
 return {salt,hash}
}
const files={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']}
function create(auth,remote,data,now=Date.now){
 const sessions=new Map(), attempts=[]
 let busy=false
 const server=http.createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:8000,keepAliveTimeout:3000},async(req,res)=>{
 res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
 res.setHeader('Cache-Control','no-store, private')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('X-Frame-Options','DENY')
 res.setHeader('Cross-Origin-Resource-Policy','same-origin')
 res.setHeader('Cross-Origin-Opener-Policy','same-origin')
 res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=(), usb=()')
 const send=(status,body={},type='application/json')=>{
 res.writeHead(status,{'Content-Type':type+'; charset=utf-8'});res.end(type==='application/json'?JSON.stringify(body):body)
 }
 try{
 const h=req.headers,host=h.host,url=req.url,localOnly=host===local
 if(!localOnly&&(!remote||!remote.login||!remote.host||host!==remote.host||h['tailscale-user-login']!==remote.login))return send(403)
 if(localOnly&&(h['tailscale-user-login']||h['x-forwarded-for']||h['x-forwarded-host']||h['forwarded']))return send(403)
 const origin=(localOnly?'http://':'https://')+host
 if(h.origin&&h.origin!==origin)return send(403)
 if(req.method==='GET'&&Object.hasOwn(files,url)){
 const [file,mime]=files[url];return send(200,fs.readFileSync(path.join(__dirname,file)),mime)
 }
 if(h['x-relaydesk']!=='1'||(h['sec-fetch-site']&&h['sec-fetch-site']!=='same-origin'))return send(403)
 if(req.method==='POST'&&(h.origin!==origin||h['content-type']!=='application/json'))return send(403)
 const cookie=localOnly?'relaydesk_local':'__Host-relaydesk', cookieFlags='; HttpOnly; SameSite=Strict; Path=/'+(localOnly?'':'; Secure')
 const id=(h.cookie||'').split(/;\s*/).find(s=>s.startsWith(cookie+'='))?.slice(cookie.length+1)
 const stamp=now()
 for(const [k,s] of sessions)if(stamp>=s.end||stamp>=s.idle)sessions.delete(k)
 if(req.method==='POST'&&url==='/login'){
 if(h['transfer-encoding']||!h['content-length']||Number(h['content-length'])>2048)return send(413)
 while(attempts.length&&stamp-attempts[0]>=600000)attempts.shift()
 if(busy||attempts.length>=6)return send(429)
 let raw=''
 req.setEncoding('utf8')
 for await(const chunk of req){raw+=chunk;if(raw.length>2048)return send(413)}
 let pw
 try{pw=JSON.parse(raw)?.password}catch{return send(400)}
 if(typeof pw!=='string'||Buffer.byteLength(pw)>512)return send(400)
 if(busy||attempts.length>=6)return send(429)
 busy=true;attempts.push(stamp)
 let valid=false
 try{valid=crypto.timingSafeEqual(await derive(pw,auth.salt),Buffer.from(auth.hash,'hex'))}finally{busy=false}
 if(!valid)return send(401)
 attempts.length=0
 sessions.delete(id)
 if(sessions.size>=6)sessions.delete(sessions.keys().next().value)
 const token=random()
 sessions.set(token,{host,idle:stamp+900000,end:stamp+14400000})
 res.setHeader('Set-Cookie',cookie+'='+token+cookieFlags)
 return send(200,{ok:true})
 }
 const session=sessions.get(id)
 if(!session||session.host!==host)return send(401)
 if(req.method==='POST'&&url==='/logout'){
 sessions.delete(id);res.setHeader('Set-Cookie',cookie+'=; Max-Age=0'+cookieFlags);return send(200,{ok:true})
 }
 if(req.method!=='GET')return send(405)
 if(h['x-interaction']==='1')session.idle=stamp+900000
 if(url==='/status')return send(200,{...data.collect().snapshot,privateUrl:remote?'https://'+remote.host:'',expires:Math.min(session.end,session.idle)})
 if(url.startsWith('/chat/')&&url.length<184){
 const detail=data.messages(url.slice(6))
 return detail?send(200,detail):send(404)
 }
 return send(404)
 }catch{if(!res.headersSent)send(503);else res.destroy()}
 })
 server.setTimeout(15000,s=>s.destroy())
 return server
}
async function main(){
 if(process.argv[2]==='enroll'){
 const cfg=await enroll(fs.readFileSync(0,'utf8').replace(/[\r\n]+$/,''))
 fs.writeFileSync(authPath,JSON.stringify(cfg),{flag:'wx',mode:0o600})
 return
 }
 const auth=JSON.parse(fs.readFileSync(authPath,'utf8'))
 let remote=null
 if(fs.existsSync(remotePath)){
 remote=JSON.parse(fs.readFileSync(remotePath,'utf8').replace(/^\uFEFF/,''))
 if(!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net:8443$/.test(remote.host)||typeof remote.login!=='string'||!remote.login.trim())throw Error('Invalid private route')
 }
 const server=create(auth,remote,require('./data.cjs'))
 server.listen(port,loop,()=>{fs.writeFileSync(path.join(__dirname,'server.pid'),String(process.pid))})
}
if(require.main===module)main().catch(()=>{console.error('RelayDesk setup is incomplete. Run the local setup shortcut.');process.exitCode=1})
module.exports={create,enroll,local}
