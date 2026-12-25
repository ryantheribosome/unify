'use strict'
const fs=require('node:fs'), path=require('node:path')
const cache=new Map()
const MAX_LOGS=48, PASS=4*1024*1024, WINDOW=512*1024
const stamp=s=>Date.parse(s)||0
const safeFile=p=>{
 try{const s=fs.lstatSync(p);return s.isFile()&&!s.isSymbolicLink()?s:null}catch{return null}
}
function parse(row,line,projects,safe){
 let event
 try{event=JSON.parse(line.replace(/^\uFEFF/,''))}catch{return}
 if(event?.type==='system'&&event.subtype==='init'){
 const home=typeof event.cwd==='string'&&path.isAbsolute(event.cwd)?projects.find(p=>path.relative(p,event.cwd)===''):undefined
 if(!home){row.accepted=false;row.rejected=true;return}
 row.accepted=true;row.home=home;row.model=safe(event.model)
 }
 if(!row.accepted||row.rejected)return
 if(event?.type==='assistant'&&Array.isArray(event.message?.content)){
 for(const item of event.message.content)if(item?.type==='tool_use'){
 row.count++;row.tools.unshift(safe(item.name));row.tools.length=Math.min(4,row.tools.length)
 }}
 if(event.type==='result')row.status=event.is_error?'Failed':'Completed'
 if(event.type==='rate_limit_event'){
 const at=stamp(event.written_at)
 if(!at)return
 const windows=event.rate_limit_info?.unifiedWindows
 for(const [k,minutes] of [['five_hour',300],['seven_day',10080]]){
 const v=windows?.[k]
 if(!Number.isFinite(v?.utilization)||!Number.isFinite(v.resetsAt))continue
 row.limits=row.limits.filter(x=>x.minutes!==minutes)
 row.limits.push({name:'Claude',minutes,used:Math.round(1000*v.utilization)/10,reset:v.resetsAt*1000,at})
 }}
}
function readJobs(dir,projects,safe,stats={}){
 const chosen=JSON.stringify(projects)
 stats.bytes=0
 if(!fs.existsSync(dir))return []
 const root=fs.lstatSync(dir)
 if(!root.isDirectory()||root.isSymbolicLink())throw Error('Unsafe job directory')
 const files=[],handle=fs.opendirSync(dir)
 try{
 for(let i=0;i<512;i++){
 const e=handle.readSync();if(!e)break
 if(!e.isFile()||!/^[\w -]{1,72}\.jsonl$/i.test(e.name))continue
 const file=path.join(dir,e.name),stat=safeFile(file)
 if(stat)files.push({file,stat,name:e.name.slice(0,-6)})
 }
 }finally{handle.closeSync()}
 const selected=files.sort((a,b)=>b.stat.mtimeMs-a.stat.mtimeMs).slice(0,MAX_LOGS)
 const keep=new Set(selected.map(f=>f.file))
 for(const file of cache.keys())if(!keep.has(file))cache.delete(file)
 const out=[]
 for(const {file,stat,name} of selected){
 let row=cache.get(file)
 if(!row||row.chosen!==chosen||row.birth!==stat.birthtimeMs||row.ino!==stat.ino||stat.size<row.size||
   (stat.size===row.size&&stat.mtimeMs!==row.at)){
 row={chosen,birth:stat.birthtimeMs,ino:stat.ino,at:0,size:0,pos:0,tools:[],limits:[],status:'Running',count:0}
 cache.set(file,row)
 }
 if(row.rejected)continue
 row.size=stat.size;row.at=stat.mtimeMs
 const n=Math.min(WINDOW,PASS-stats.bytes,row.size-row.pos)
 if(n>0){
 const buf=Buffer.alloc(n),fd=fs.openSync(file,'r')
 let read
 try{read=fs.readSync(fd,buf,0,n,row.pos)}finally{fs.closeSync(fd)}
 stats.bytes+=read
 const end=buf.lastIndexOf(10,read-1)+1
 if(!end&&read===WINDOW){row.rejected=true;continue}
 if(end){
 for(const line of buf.toString('utf8',0,end).split('\n')){
 if(line.trim())parse(row,line,projects,safe)
 if(row.rejected)break
 }
 row.pos+=end
 }
 }
 if(!row.accepted||row.rejected)continue
 let status=row.status
 const state=file.slice(0,-6)+'.status'
 if(safeFile(state)?.size<=128){
 const value=fs.readFileSync(state,'utf8').trim()
 if(['Completed','Running','Failed'].includes(value))status=value
 }
 if(row.pos<row.size)status='Indexing'
 else if(status==='Running'&&Date.now()-row.at>300000)status='Quiet'
 out.push({name:safe(name),project:row.home,status,at:row.at,count:row.count,model:row.model,tools:[...row.tools],limits:[...row.limits]})
 }
 return out
}
module.exports={readJobs}
