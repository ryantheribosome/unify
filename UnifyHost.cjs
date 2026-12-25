'use strict'
// Unify.exe owns this private pipe. No browser automation or network-facing launcher.
const fs=require('node:fs'), path=require('node:path'), net=require('node:net')
const {once}=require('node:events'),{fork}=require('node:child_process')
const {createInterface}=require('node:readline')
const {pathToFileURL}=require('node:url')
const {install,rollback}=require('./unify-update.cjs')
const test=process.argv.includes('--smoke')
const home=path.join(process.env.LOCALAPPDATA,'Unify')
const base=test?path.join(home,'DesktopSandbox'):home
const address='127.0.0.1'
let server,closing=false
function stop(){
 if(closing)return
 closing=true
 if(server?.connected)server.send('shutdown',()=>{})
 if(server)setTimeout(()=>server.kill(),14000).unref()
 process.stdin.destroy()
}
function note(text){
 try{fs.appendFileSync(path.join(base,'browser-update.log'),new Date().toISOString()+' '+text+'\n')}catch{}
}
// Resolves when the server ends, with whether it ever became ready.
async function run(args,cwd,env,port){
 server=fork(path.join(__dirname,fs.existsSync(path.join(__dirname,'dist/bin.mjs'))?'dist/bin.mjs':'.local/t3code/apps/server/dist/bin.mjs'),args,{cwd,env,windowsHide:true,silent:true,execArgv:['--import',pathToFileURL(path.join(__dirname,'unify-stop.cjs')).href]})
 server.stderr.resume()
 let paired=false
 createInterface({input:server.stdout}).on('line',line=>{
   const url=line.match(/pairingUrl:\s*(http:\/\/[^\s]+)/)?.[1]
   if(!paired&&url&&new URL(url).origin==='http://'+address+':'+port){
     paired=true
     process.stdout.write(url+'\n')
   }
 })
 await once(server,'exit')
 return paired
}
async function start(){
 if(!test&&!fs.existsSync(path.join(base,'userdata','statev2.sqlite')))throw Error('missing profile')
 const guard=net.createServer()
 guard.listen(test?0:49427,address)
 await once(guard,'listening')
 const port=guard.address().port
 await new Promise(resolve=>guard.close(resolve))
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(T3CODE_|UNIFY_|VITE_)/i.test(k)))
 Object.assign(env,{UNIFY_LOCAL_DESKTOP:'1',T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD:'false',T3CODE_TAILSCALE_SERVE:'false',T3CODE_TELEMETRY_ENABLED:'false'})
 try{
  const {refresh}=require('./codex-path.cjs')
  for(const key of Object.keys(env))if(/^path$/i.test(key))env[key]=refresh(env[key])
 }catch{} // Codex lookup is optional; Unify still starts without it
 if(test)Object.assign(env,{USERPROFILE:base,HOME:base,CODEX_HOME:path.join(base,'codex'),CLAUDE_CONFIG_DIR:path.join(base,'claude')})
 const args=['--mode','web','--host',address,'--port',String(port),'--base-dir',base,'--no-browser']
 if(test){for(const sub of ['codex','claude','sample'])fs.mkdirSync(path.join(base,sub),{recursive:true})}
 if(test)args.push('--auto-bootstrap-project-from-cwd')
 const cwd=test?path.join(base,'sample'):base
 process.stdin.once('data',stop).once('end',stop).resume()
 // The port check above leaves this the only Unify using the build. Smoke tests leave it alone.
 let updated=false
 if(!test||process.env.UNIFY_TEST_UPDATE)try{updated=await install(__dirname);if(updated)note('INSTALLED the waiting build')}catch(err){note('KEPT the current build ('+err.code+')')}
 if(closing)return
 if(!await run(args,cwd,env,port)&&updated&&!closing){
  await rollback(__dirname)
  note('WENT BACK to the previous build, the new one did not start')
  await run(args,cwd,env,port)
 }
 if(!closing)process.exitCode=1
 process.stdin.destroy()
}
start().catch(err=>{process.stdout.write(err.code==='EADDRINUSE'?'BUSY\n':'FAILED\n');process.exitCode=1;stop()})

