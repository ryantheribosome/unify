'use strict'
// Claude Code keeps one log per session, grouped by launch folder. Sessions that T3 started are left to the T3 reader.
const fs=require('node:fs'),path=require('node:path')
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const SHOWN=30, EXAMINED=200, TAIL=700000, CHAT=12000000, AGENTS=40
const origins=new Map(), summaries=new Map()
const plain=file=>{try{const s=fs.lstatSync(file);return s.isSymbolicLink()?null:s}catch{return null}}
const count=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0?n:0
const folderOf=project=>project.replace(/[^a-zA-Z0-9]/g,'-')

// Different paths can share a folder name, so the first record that names a directory decides. It never changes.
function origin(file,stat){
 const known=origins.get(file)
 if(known&&known.ino===stat.ino&&known.birth===stat.birthtimeMs)return known
 const fd=fs.openSync(file,'r')
 try{
 // A pasted image can make the first line very long.
 for(const size of [262144,4194304]){
 const buf=Buffer.alloc(Math.min(size,stat.size)), read=fs.readSync(fd,buf,0,buf.length,0), lines=buf.toString('utf8',0,read).split('\n')
 if(read<stat.size)lines.pop()
 for(const line of lines){
 let a;try{a=JSON.parse(line)}catch{continue}
 if(typeof a?.cwd!=='string')continue
 const found={ino:stat.ino,birth:stat.birthtimeMs,cwd:a.cwd,entry:a.entrypoint}
 origins.set(file,found);return found
 }
 if(read>=stat.size)return null
 }
 return null
 }finally{fs.closeSync(fd)}
}
function read(file,size,{tail,clean,safeTool,time,said},chat){
 const data={title:'',model:'',effort:'',status:'Quiet',at:0,started:0,tools:[],messages:[],used:0,tokens:0}, usage=new Map()
 let named='',prompt=''
 data.partial=tail(file,size,a=>{
 if(!a||typeof a!=='object')return
 if(a.type==='custom-title'&&typeof a.customTitle==='string')named=a.customTitle
 if(a.type==='last-prompt'&&typeof a.lastPrompt==='string')prompt=said('user',a.lastPrompt)||prompt
 if((a.type!=='user'&&a.type!=='assistant')||a.isSidechain||a.isMeta||a.isCompactSummary||a.isVisibleInTranscriptOnly)return
 const m=a.message||{}, at=time(a.timestamp), parts=typeof m.content==='string'?[{type:'text',text:m.content}]:Array.isArray(m.content)?m.content.filter(x=>x&&typeof x==='object'):[]
 const say=text=>{const body=clean(text).trim();if(chat&&body)data.messages.push({at,role:a.type,text:body})}
 data.at=at||data.at;data.started||=at
 if(a.type==='assistant'){
 if(typeof m.model==='string'&&!m.model.startsWith('<')){data.model=m.model;data.effort=typeof a.effort==='string'?a.effort:''}
 data.status=!m.stop_reason||m.stop_reason==='tool_use'?'Running':'Completed'
 for(const p of parts){
 if(p.type==='tool_use'){data.tools.unshift(safeTool(p.name));data.tools.length=Math.min(4,data.tools.length)}
 if(p.type==='text'&&typeof p.text==='string')say(said('assistant',p.text))
 }
 if(m.usage){
 // One reply is written as several records that repeat the same usage.
 const u=m.usage, total=count(u.input_tokens)+count(u.cache_creation_input_tokens)+count(u.cache_read_input_tokens)+count(u.output_tokens)
 usage.set(m.id||a.uuid,total);if(total)data.used=total
 }
 return
 }
 data.status='Running'
 // Tool results, and messages from other agents or background tasks, are also stored as user records.
 const internal=a.toolUseResult!==undefined||!!a.sourceToolUseID||parts.some(p=>p.type==='tool_result')||(typeof a.origin?.kind==='string'&&a.origin.kind!=='human')
 for(const p of parts)if(p.type==='text'&&typeof p.text==='string'){
 const text=p.text.trim()
 if(text.startsWith('[Request interrupted')){data.status='Stopped';continue}
 if(!internal)say(said('user',text))
 }
 })
 data.title=clean(named||prompt,100).split('\n')[0]
 // A total or start time from part of a log would be wrong, so none is given.
 if(data.partial)data.started=0
 else data.tokens=[...usage.values()].reduce((a,b)=>a+b,0)
 return data
}
// Skipped sessions are dropped before the limits, so they cannot push ordinary chats out of the list.
function sessions(root,project,tools,skip=new Set()){
 const dir=path.join(root,folderOf(project)), stat=plain(dir)
 if(!stat?.isDirectory())return []
 const files=[]
 for(const e of fs.readdirSync(dir,{withFileTypes:true})){
 if(!e.isFile()||!e.name.endsWith('.jsonl')||!uuid.test(e.name.slice(0,-6))||skip.has(e.name.slice(0,-6)))continue
 const file=path.join(dir,e.name), s=plain(file)
 if(s?.isFile())files.push({id:e.name.slice(0,-6),file,stat:s})
 }
 const out=[]
 for(const {id,file,stat} of files.sort((a,b)=>b.stat.mtimeMs-a.stat.mtimeMs).slice(0,EXAMINED)){
 if(out.length>=SHOWN)break
 try{
 const from=origin(file,stat)
 if(!from||['t3-code','sdk-cli'].includes(from.entry)||!path.isAbsolute(from.cwd)||path.relative(project,from.cwd)!=='')continue
 let row=summaries.get(file)
 if(!row||row.size!==stat.size||row.mtime!==stat.mtimeMs){row={size:stat.size,mtime:stat.mtimeMs,data:read(file,TAIL,tools,false)};summaries.set(file,row)}
 if(row.data.at)out.push({id,file,...row.data})
 }catch{}
 }
 if(summaries.size>1000)summaries.clear()
 if(origins.size>5000)origins.clear()
 return out
}
function subagents(file,{clean}){
 const dir=path.join(file.slice(0,-6),'subagents'), out=[]
 if(!plain(path.dirname(dir))?.isDirectory()||!plain(dir)?.isDirectory())return out
 for(const name of fs.readdirSync(dir)){
 if(!/^agent-[\w-]{1,80}\.meta\.json$/.test(name))continue
 const meta=path.join(dir,name), size=plain(meta), log=plain(meta.slice(0,-10)+'.jsonl')
 if(!size?.isFile()||size.size>65536||!log?.isFile())continue
 let m;try{m=JSON.parse(fs.readFileSync(meta,'utf8'))}catch{continue}
 out.push({name:clean(m?.description,90)||'Subagent',detail:[m?.agentType,m?.model].filter(x=>typeof x==='string').map(x=>clean(x,48)).join(' · '),status:m?.finished===true?'Completed':'Running',at:log.mtimeMs})
 }
 return out.sort((a,b)=>b.at-a.at).slice(0,AGENTS)
}
module.exports={sessions,subagents,open:(file,tools)=>read(file,CHAT,tools,true)}
