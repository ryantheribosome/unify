'use strict'
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const home = os.homedir(), codex = path.join(home,'.codex'), t3 = path.join(home,'.t3','userdata')
const project = path.resolve(__dirname)
const monitor = path.join(home,'AppData','Local','RelayDesk','activity')
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const numeric = n => typeof n==='number' && Number.isFinite(n) && n>=0 ? n : 0
const time = x => numeric(Date.parse(x))
const newest = (a,b)=>b.at-a.at
const fileText = file=>fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'').trim()
function clean(s,n=32000){
 if(typeof s!=='string')return ''
 return s.slice(0,n).replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[key hidden]')
 .replace(/(?:\b(?:Bearer|Basic)\s+\S+|\b(?:sk-[\w-]{12,}|gh[pousr]_\w{15,}|github_pat_\w+|AKIA[A-Z0-9]{16}|tskey-[\w-]+)|\b(?:password|api[_-]?key|token|secret|authorization)\s*[:=]\s*\S+|https?:\/\/\S*[?#]\S*)/gi,'[hidden]')
 + (s.length>n?' …':'')
}
const safeTool = value=>String(value||'').split('__').pop().replace(/[^a-z0-9_. -]/gi,'').slice(0,48)
function readDB(file,fn){
 const db=new DatabaseSync(file,{readOnly:true,allowExtension:false,timeout:600})
 try{db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
 return fn((sql,...args)=>db.prepare(sql).all(...args))}finally{db.close()}
}
function tail(file,size,fn){
 const fd=fs.openSync(file,'r')
 try{
 const length=fs.fstatSync(fd).size, start=Math.max(0,length-size)
 const buf=Buffer.alloc(length-start)
 const bytes=fs.readSync(fd,buf,0,buf.length,start)
 const lines=buf.toString('utf8',0,bytes).split('\n')
 if(start)lines.shift()
 for(let line of lines){if(!line)continue
 let a;try{a=JSON.parse(line.replace(/^\uFEFF/,''))}catch{continue}
 fn(a)}
 return !!start
 }finally{fs.closeSync(fd)}
}
function codexLog(row,chat=false){
 const file=String(row.rollout_path).replace(/^\\\\\?\\/,'')
 const root=path.join(codex,'sessions')
 if(!uuid.test(row.id)||!new RegExp('^\\d{4}\\\\\\d{2}\\\\\\d{2}\\\\rollout-[\\dT-]+-'+row.id+'\\.jsonl$','i').test(path.relative(root,fs.realpathSync.native(file))))throw Error('Unknown session path')
 const data={messages:[],tools:[],limits:[],status:'Quiet',at:row.at}
 data.partial=tail(file,chat?12000000:700000,a=>{
 const b=a.payload||{}, at=time(a.timestamp)
 if(a.type==='event_msg'){
 if(b.type==='task_started')data.status='Running'
 if(b.type==='task_complete')data.status='Completed'
 if(b.type==='turn_aborted')data.status='Stopped'
 if(b.type==='token_count' && b.rate_limits?.limit_id==='codex'){
 const limits=[b.rate_limits.primary,b.rate_limits.secondary].filter(x=>x && typeof x.used_percent==='number')
 if(limits.length)data.limits=limits.map(x=>({name:'Codex',minutes:numeric(x.window_minutes),used:numeric(x.used_percent),reset:numeric(x.resets_at)*1000,at}))
 }}
 if(a.type!=='response_item')return
 if(b.type==='function_call'||b.type==='custom_tool_call'){
 data.tools.unshift(safeTool(b.name));data.tools.length=Math.min(data.tools.length,4)
 if(data.status==='Quiet')data.status='Activity'
 }
 if(!chat||b.type!=='message'||!['assistant','user'].includes(b.role))return
 if(b.role==='assistant'&&!['final_answer','commentary',null,undefined].includes(b.phase))return
 if(!Array.isArray(b.content))return
 let body=b.content.filter(x=>x.type==='input_text'||x.type==='output_text').map(x=>x.text).join('\n').trim()
 if(body.startsWith('<send_user_message_question_reply>')){try{body=JSON.parse(body.split('>')[1].split('<')[0]).map(x=>x.answer).join('\n')}catch{return}}
 if(!body||/^(?:# AGENTS\.md|<environment_context>|<permissions instructions>|<subagent_notification>|<turn_aborted>|<INSTRUCTIONS>|<system-reminder>)/i.test(body))return
 data.messages.push({at,role:b.role,text:clean(body)})
 })
 if(data.status==='Running'&&Date.now()-row.at>300000)data.status='Quiet'
 return data
}
const beeCache=new Map()
function beeJobs(){
 const dir=path.join(monitor,'jobs'), rows=[]
 for(const name of fs.readdirSync(dir).filter(n=>/^[\w -]+\.jsonl$/i.test(n))){
 const file=path.join(dir,name), stat=fs.lstatSync(file)
 if(!stat.isFile()||stat.isSymbolicLink())continue
 const at=stat.mtimeMs
 let info=beeCache.get(name)
 if(!info||info.at!==at||info.size!==stat.size){
 info={name:name.slice(0,-6),at,size:stat.size,status:'Running',tools:[],limits:[],count:0}
 let accepted=false
 if(stat.size>60e6)continue
 tail(file,60e6,x=>{
 if(x.type==='system'&&x.subtype==='init'){
 const cwd=String(x.cwd||'')
 accepted=cwd===project||path.dirname(cwd)===monitor
 if(accepted)info.model=safeTool(x.model)
 }
 if(!accepted)return
 if(x.type==='assistant'&&Array.isArray(x.message?.content))for(const item of x.message.content){
 if(item.type==='tool_use'){info.count++;info.tools.unshift(safeTool(item.name));info.tools.length=Math.min(4,info.tools.length)}
 }
 if(x.type==='result')info.status=x.is_error?'Failed':'Completed'
 if(x.type==='rate_limit_event'){
 const w=x.rate_limit_info?.unifiedWindows||{}
 for(const [key,minutes] of [['five_hour',300],['seven_day',10080]]){
 const v=w[key]
 if(typeof v?.utilization==='number'){
 info.limits=info.limits.filter(x=>x.minutes!==minutes)
 info.limits.push({name:'Claude',minutes,used:Math.round(v.utilization*1000)/10,reset:numeric(v.resetsAt)*1000,at:time(x.written_at)||at})
 }}
 }
 })
 if(!accepted)continue
 beeCache.set(name,info)
 }
 let status=info.status
 try{const s=fileText(file.replace(/\.jsonl$/,'.status'));if(['Failed','Completed','Running'].includes(s))status=s}catch{}
 if(status==='Running'&&Date.now()-at>300000)status='Quiet'
 rows.push({...info,status})
 }
 return rows.sort(newest)
}
const P='orchestration_v2_projection_'
function t3rows(){
 const env=fileText(path.join(t3,'environment-id'))
 return readDB(path.join(t3,'statev2.sqlite'),query=>{
 const rows=query('SELECT u.thread_id AS id,u.title,u.updated_at AS stamp,u.default_provider AS provider, (SELECT status FROM '+P+'runs WHERE thread_id=u.thread_id ORDER BY ordinal DESC LIMIT 1) AS status, json_extract(b.payload_json,\'$.nativeThreadRef.nativeId\') AS native FROM '+P+'threads u JOIN projection_projects p ON p.project_id=u.project_id LEFT JOIN '+P+'provider_threads b ON b.provider_thread_id=u.active_provider_thread_id WHERE p.workspace_root=? COLLATE NOCASE AND p.deleted_at IS NULL AND u.archived_at IS NULL AND u.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM '+P+'subagents s WHERE s.child_thread_id=u.thread_id) ORDER BY u.updated_at DESC LIMIT 80',project)
 const agents=query('SELECT s.status,s.updated_at AS stamp,s.thread_id AS parent,s.child_thread_id AS child,s.driver,json_extract(s.payload_json,\'$.title\') AS title FROM '+P+'subagents s ORDER BY s.updated_at DESC LIMIT 120').filter(s=>rows.some(r=>s.parent===r.id))
 const tools=id=>id?query("SELECT CASE WHEN type='dynamic_tool' THEN json_extract(payload_json,'$.toolName') ELSE type END AS tool FROM "+P+"turn_items WHERE thread_id=? AND type IN ('command_execution','file_change','dynamic_tool','web_search','subagent') ORDER BY updated_at DESC LIMIT 4",id).map(x=>safeTool(x.tool)):[]
 for(const a of agents)a.tools=tools(a.child)
 for(const r of rows)r.tools=tools(r.id)
 return {agents,rows:rows.map(r=>({...r,at:time(r.stamp),link:uuid.test(env)&&/^[\w.:-]{1,160}$/.test(r.id)?'https://app.t3.codes/threads/'+env+'/'+encodeURIComponent(r.id):''}))}
 })
}
function localRows(){
 return readDB(path.join(codex,'state_5.sqlite'),query=>query('SELECT id,rollout_path,updated_at*1000 AS at,title,agent_path,agent_nickname FROM threads WHERE (cwd=? COLLATE NOCASE OR cwd=? COLLATE NOCASE) AND archived=0 AND (agent_path IS NOT NULL OR length(title)>0) ORDER BY updated_at DESC LIMIT 500',project,path.toNamespacedPath(project)))
}
let cached
function collect(){
 if(cached&&Date.now()-cached.at<5000)return cached
 const warnings=[], snapshot={at:Date.now(),warnings,chats:[],agents:[],limits:[],usage:[]}, entries=new Map()
 let locals=[], remote={rows:[],agents:[]}, jobs=[]
 try{locals=localRows()}catch{warnings.push('Codex history unavailable')}
 try{remote=t3rows()}catch{warnings.push('T3 history unavailable')}
 try{jobs=beeJobs()}catch{warnings.push('RelayDesk unavailable')}
 function add(r,local){
 const id=(r?'t':'c')+(r||local).id
 const latest=local&&(!r||local.at>r.at+1000)
 const source=r?'T3':'Codex'
 const row={id,at:Math.max(r?.at||0,local?.at||0),title:clean(r?.title||local?.title,100)||'Untitled chat',source,link:r?.link||'',status:safeTool(r?.status)}
 entries.set(id,{r,local,latest})
 snapshot.chats.push(row)
 }
 for(const r of remote.rows)add(r,locals.find(x=>x.id===r.native))
 for(const l of locals.filter(x=>!x.agent_path&&!remote.rows.some(r=>r.native===x.id)).slice(0,60))add(null,l)
 snapshot.chats.sort(newest)
 const selected=locals.filter(x=>!x.agent_path).slice(0,3).concat(locals.filter(x=>x.agent_path).slice(0,10))
 for(const l of selected){
 try{
 const log=codexLog(l)
 if(!l.agent_path){
 if(!snapshot.limits.length&&log.limits.length)snapshot.limits.push(...log.limits)
 const row=snapshot.chats.find(c=>entries.get(c.id).local===l)
 if(row&&entries.get(row.id).latest)row.status=log.status
 if(l!==selected[0]&&log.status!=='Running')continue
 }
 snapshot.agents.push({name:l.agent_path?safeTool(l.agent_nickname||l.agent_path.split('/').pop()):'Codex',detail:l.agent_path?'Codex subagent':clean(l.title,78),status:log.status,at:l.at,tools:log.tools,group:l.agent_path?'Subagents':'Codex'})
 }catch{if(l===selected[0])warnings.push('Latest Codex activity unavailable')}
 }
 for(const r of remote.rows){
 const isBee=r.provider==='claudeAgent'
 if(!isBee&&(!r.status||['completed','failed','cancelled','interrupted'].includes(r.status)||selected.some(l=>l.id===r.native)))continue
 snapshot.agents.push({name:isBee?'Claude · T3':'Codex · T3',group:isBee?'Claude':'Codex',detail:clean(r.title,84),status:safeTool(r.status),at:r.at,tools:r.tools})
 }
 for(const j of jobs.slice(0,25))snapshot.agents.push({name:j.name,group:'Claude',at:j.at,status:j.status,detail:(j.model||'Claude')+' · '+j.count+' calls',tools:j.tools})
 for(const j of jobs)for(const l of j.limits)if(!snapshot.limits.some(x=>x.name===l.name&&x.minutes===l.minutes))snapshot.limits.push(l)
 for(const a of remote.agents)snapshot.agents.push({name:clean(a.title,90)||'T3 agent',detail:'T3 · '+safeTool(a.driver),group:'Subagents',at:time(a.stamp),status:safeTool(a.status),tools:a.tools})
 snapshot.agents.sort((a,b)=>Number(/^running$|^working$/i.test(b.status))-Number(/^running$|^working$/i.test(a.status))||newest(a,b))
 try{
 const cache=JSON.parse(fileText(path.join(t3,'usage-summary-cache-v1.json')))
 const summary=cache.entries.map(e=>e.summary).sort((a,b)=>time(b.readAt)-time(a.readAt))[0]
 const map=new Map()
 for(const b of summary.buckets){
 const name=safeTool(b.provider), v=b.totals, n=['uncachedInputTokens','cachedInputTokens','cacheCreationTokens','outputTokens'].reduce((s,k)=>s+numeric(v[k]),0)
 map.set(name,(map.get(name)||0)+n)
 }
 snapshot.usage=Array.from(map,([name,tokens])=>({name,tokens,from:clean(summary.sinceDay,10),to:clean(summary.untilDay,10),at:time(summary.readAt)}))
 }catch{warnings.push('T3 usage cache unavailable')}
 return cached={at:snapshot.at,snapshot,entries}
}
function messages(id){
 const entry=collect().entries.get(id)
 if(!entry)return null
 const {r,local,latest}=entry
 let list=[],partial=false
 if(latest){
 const log=codexLog(local,true);list=log.messages;partial=log.partial
 }else if(r){
 list=readDB(path.join(t3,'statev2.sqlite'),q=>q('SELECT role,created_at AS stamp,json_extract(payload_json,\'$.text\') AS body FROM '+P+'messages WHERE thread_id=? AND role IN (\'assistant\',\'user\') ORDER BY created_at DESC LIMIT 101',r.id)).reverse().map(x=>({role:x.role,at:time(x.stamp),text:clean(x.body)}))
 }
 return {messages:list.slice(-100),partial:partial||list.length>100,localNewer:!!(r&&latest)}
}
module.exports={collect,messages,clean}
