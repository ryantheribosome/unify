'use strict'
// Limit the lifetime of a foreground Serve process to a single verified console session.
// No persistent Tailscale configuration is requested by this helper.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process')
function alive(pid){
 if(!Number.isSafeInteger(pid)||pid<1)return false
 try{process.kill(pid,0);return true}catch{return false}
}
function validLease(file,owner,server,now=Date.now()){
 try{
 const stat=fs.statSync(file)
 return stat.isFile()&&now>=stat.mtimeMs-1000&&now-stat.mtimeMs<15000&&
 fs.readFileSync(file,'utf8')===owner+':'+server&&alive(owner)&&alive(server)
 }catch{return false}
}
function run(){
 const [owner,server]=process.argv.slice(2).map(Number)
 const lease=path.join(__dirname,'route.lease')
 if(!validLease(lease,owner,server))throw Error('No valid session')
 const child=spawn(path.join(process.env.ProgramFiles,'Tailscale','tailscale.exe'),
 ['serve','--https=8443','http://127.0.0.1:49322'],{stdio:'ignore',windowsHide:true,shell:false})
 const ready=path.join(__dirname,'route.ready')
 const close=()=>{
 clearInterval(timer)
 try{fs.unlinkSync(ready)}catch{}
 if(child.exitCode===null&&!child.killed)child.kill()
 }
 const timer=setInterval(()=>{if(!validLease(lease,owner,server))close()},500)
 child.once('error',()=>{close();process.exitCode=1})
 child.once('exit',close)
 process.once('exit',close)
}
if(require.main===module)run()
module.exports={validLease}
