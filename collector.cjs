'use strict'
// File scans and SQLite work must not block the HTTP server or logout.
const {isMainThread,Worker,parentPort}=require('node:worker_threads')
if(!isMainThread){
 const data=require('./data.cjs')
 parentPort.on('message',({id,chat})=>{
 try{parentPort.postMessage({id,result:chat===null?{snapshot:data.collect().snapshot}:data.messages(chat)})}
 catch{parentPort.postMessage({id,failed:true})}
 })
}else{
 function createCollector(fixtureRoot,fixtureProjects){
 let thread,serial=0
 const pending=new Map()
 function stop(){
 const old=thread;thread=null
 for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error('Reader unavailable'))}
 pending.clear()
 if(old)return old.terminate()
 }
 function read(chat){
 for(const p of pending.values())if(p.chat===chat)return p.promise
 if(pending.size>=8)return Promise.reject(Error('Reader busy'))
 if(!thread){
 const w=new Worker(__filename,{workerData:{fixtureRoot,fixtureProjects},resourceLimits:{maxOldGenerationSizeMb:192}})
 thread=w
 w.on('error',()=>{if(thread===w)stop()})
 w.on('exit',()=>{if(thread===w)stop()})
 w.on('message',({id,result,failed})=>{
 const entry=pending.get(id)
 if(!entry)return
 pending.delete(id);clearTimeout(entry.timer)
 if(failed)entry.reject(Error('Read failed'))
 else entry.resolve(result)
 if(!pending.size)w.unref()
 })
 }
 thread.ref()
 const id=++serial
 let resolve,reject
 const promise=new Promise((ok,no)=>{resolve=ok;reject=no})
 pending.set(id,{chat,promise,resolve,reject,timer:setTimeout(stop,8500)})
 thread.postMessage({id,chat})
 return promise
 }
 return {collect:()=>read(null),messages:id=>read(id),stop}
 }
 module.exports={...createCollector(),createCollector}
}
