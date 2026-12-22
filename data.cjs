'use strict'
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const {workerData} = require('node:worker_threads')
const home = workerData?.fixtureRoot || os.homedir(), codex = path.join(home,'.codex'), t3 = path.join(home,'.t3','userdata')
const workspaceFile=path.join(__dirname,'workspace.json')
const project = workerData?.fixtureRoot ? path.join(home,'project') :
 fs.existsSync(workspaceFile) ? JSON.parse(fs.readFileSync(workspaceFile,'utf8')).path : __dirname
if(typeof project!=='string'||!path.isAbsolute(project)||project===path.parse(project).root)throw Error('Select one workspace')
const monitor = path.join(home,'AppData','Local','RelayDesk','activity')
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const numeric = n => typeof n==='number' && Number.isFinite(n) && n>=0 ? n : 0
const time = x => numeric(Date.parse(x))
const newest = (a,b)=>b.at-a.at
const fileText = file=>fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'').trim()
function clean(s,n=32000){
 if(typeof s!=='string')return ''
 // A truncated secret must never be shown just because its terminator is outside the preview.
 if(s.length>512000)return '[large field omitted]'
 const masked=s.replace(/-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[key hidden]')
 .replace(/(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-csrf-token|\.?roblosecurity)["']?\s*[:=][^\r\n]*/gi,'[hidden]')
 .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/gi,'[hidden]')
 .replace(/["']?[\w.-]{0,80}(?:password|passwd|api[_-]?key|token|secret|session[_-]?(?:key|id)|private[_-]?key)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\\r\n])*(?:"|$)|'[^'\r\n]*(?:'|$)|[^\s,;]+)/gim,'[hidden]')
 .replace(/(?:_\|WARNING:-DO-NOT-SHARE-THIS[^\s]*|(?:sk-|gh[pousr]_|github_pat_|AKIA|tskey-|rblx[_-]|rbx[_-])[\w.+/=-]{10,}|eyJ[\w-]{5,}\.[\w-]+\.[\w-]+|https?:\/\/[^\s/?#]*@[^\s]+|https?:\/\/[^\s?#]*[?#]\S*)/gi,'[hidden]')
 return masked.slice(0,n)+(masked.length>n?' …':'')
}
const recent=(s,at)=>/^(?:running|active|working|in_progress)$/i.test(s||'')&&Date.now()-at>300000?'Quiet':safeTool(s)
const safeTool = value=>clean(String(value||''),120).split('__').pop().replace(/[^a-z0-9_. -]/gi,'').slice(0,48)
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
 if(b.role==='user'&&/^<(?:[\w-]+)[ >]/.test(body))return
 if(!body||/^(?:# AGENTS\.md|<environment_context>|<permissions instructions>|<subagent_notification>|<turn_aborted>|<INSTRUCTIONS>|<system-reminder>)/i.test(body))return
 data.messages.push({at,role:b.role,text:clean(body)})
 })
 if(data.status==='Running'&&Date.now()-row.at>300000)data.status='Quiet'
 return data
}
const {readJobs}=require('./jobs.cjs')
function beeJobs(){return readJobs(path.join(monitor,'jobs'),project,safeTool)}
const P='orchestration_v2_projection_'
function t3rows(){
 const env=fileText(path.join(t3,'environment-id'))
 return readDB(path.join(t3,'statev2.sqlite'),query=>{
 const rows=query('SELECT u.thread_id AS id,u.title,u.updated_at AS stamp,u.default_provider AS provider, (SELECT status FROM '+P+'runs WHERE thread_id=u.thread_id ORDER BY ordinal DESC LIMIT 1) AS status, json_extract(b.payload_json,\'$.nativeThreadRef.nativeId\') AS native FROM '+P+'threads u JOIN projection_projects p ON p.project_id=u.project_id LEFT JOIN '+P+'provider_threads b ON b.provider_thread_id=u.active_provider_thread_id WHERE p.workspace_root=? COLLATE NOCASE AND p.deleted_at IS NULL AND u.archived_at IS NULL AND u.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM '+P+'subagents s WHERE s.child_thread_id=u.thread_id) ORDER BY u.updated_at DESC LIMIT 80',project)
 const allowed=rows.map(r=>r.id)
 const agents=allowed.length?query("SELECT s.status,s.updated_at AS stamp,s.thread_id AS parent,s.child_thread_id AS child,s.driver,json_extract(s.payload_json,'$.title') AS title FROM "+P+"subagents s WHERE s.thread_id IN ("+allowed.map(()=>'?').join(',')+") ORDER BY s.updated_at DESC LIMIT 120",...allowed):[]
 function attachTools(row,id){
 const items=id?query("SELECT updated_at,CASE WHEN type='dynamic_tool' THEN json_extract(payload_json,'$.toolName') ELSE type END AS tool FROM "+P+"turn_items WHERE thread_id=? AND type IN ('command_execution','file_change','dynamic_tool','web_search','subagent') ORDER BY updated_at DESC LIMIT 4",id):[]
 row.tools=items.map(x=>safeTool(x.tool))
 if(items.length&&time(items[0].updated_at)>time(row.stamp))row.stamp=items[0].updated_at
 }
 for(const a of agents)attachTools(a,a.child)
 for(const r of rows)attachTools(r,r.id)
 return {agents,rows:rows.map(r=>({...r,at:time(r.stamp),link:uuid.test(env)&&/^[\w.:-]{1,160}$/.test(r.id)?'https://app.t3.codes/threads/'+env+'/'+encodeURIComponent(r.id):''}))}
 })
}
function localRows(){
 return readDB(path.join(codex,'state_5.sqlite'),query=>query('SELECT id,rollout_path,updated_at*1000 AS at,CASE WHEN length(name)>0 THEN name ELSE title END AS title,agent_path,agent_nickname FROM threads WHERE (cwd=? COLLATE NOCASE OR cwd=? COLLATE NOCASE) AND archived=0 AND (agent_path IS NOT NULL OR length(title)>0 OR length(name)>0) ORDER BY updated_at DESC LIMIT 500',project,path.toNamespacedPath(project)))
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
 row.status=recent(row.status,row.at)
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
 const group=r.provider==='claudeAgent'?'Claude':r.provider==='codex'?'Codex':'Other'
 const isBee=group==='Claude'
 if(!isBee&&(!r.status||['completed','failed','cancelled','interrupted'].includes(r.status)||selected.some(l=>l.id===r.native)))continue
 snapshot.agents.push({name:group+' · T3',group,detail:clean(r.title,84),status:recent(r.status,r.at),at:r.at,tools:r.tools})
 }
 for(const j of jobs.slice(0,25))snapshot.agents.push({name:j.name,group:'Claude',at:j.at,status:j.status,detail:(j.model||'Claude')+' · '+j.count+' calls',tools:j.tools})
 for(const j of jobs)for(const l of j.limits)if(!snapshot.limits.some(x=>x.name===l.name&&x.minutes===l.minutes))snapshot.limits.push(l)
 for(const a of remote.agents)snapshot.agents.push({name:clean(a.title,90)||'T3 agent',detail:'T3 · '+safeTool(a.driver),group:'Subagents',at:time(a.stamp),status:recent(a.status,time(a.stamp)),tools:a.tools})
 snapshot.agents.sort((a,b)=>Number(/^running$|^working$/i.test(b.status))-Number(/^running$|^working$/i.test(a.status))||newest(a,b))
 try{
 const usageFile=path.join(t3,'usage-summary-cache-v1.json')
 if(fs.statSync(usageFile).size>8000000)throw Error('Large usage index')
 const cache=JSON.parse(fileText(usageFile))
 const summary=cache.entries.map(e=>e.summary).sort((a,b)=>time(b.readAt)-time(a.readAt))[0]
 const map=new Map()
 for(const b of summary.buckets){
 const name=safeTool(b.provider), v=b.totals, n=['uncachedInputTokens','cachedInputTokens','cacheCreationTokens','outputTokens'].reduce((s,k)=>s+numeric(v[k]),0)
 map.set(name,(map.get(name)||0)+n)
 }
 snapshot.usage=Array.from(map,([name,tokens])=>({name,tokens,from:clean(summary.sinceDay,10),to:clean(summary.untilDay,10),at:time(summary.readAt)}))
 }catch{warnings.push('T3 usage cache unavailable')}
 return cached={at:Date.now(),snapshot,entries}
}
function messages(id){
 const entry=collect().entries.get(id)
 if(!entry)return null
 const {r,local,latest}=entry
 let list=[],partial=false
 if(latest){
 const log=codexLog(local,true);list=log.messages;partial=log.partial
 }else if(r){
 list=readDB(path.join(t3,'statev2.sqlite'),q=>q('SELECT role,created_at AS stamp,CASE WHEN length(payload_json)<=600000 THEN json_extract(payload_json,\'$.text\') ELSE \'[large message omitted]\' END AS body FROM '+P+'messages WHERE thread_id=? AND role IN (\'assistant\',\'user\') ORDER BY created_at DESC LIMIT 101',r.id)).reverse().map(x=>({role:x.role,at:time(x.stamp),text:clean(x.body)}))
 }
 let bytes=0,visible=[]
 for(const m of list.slice(-100).reverse()){
 bytes+=Buffer.byteLength(m.text)
 if(bytes>160000)break
 visible.unshift(m)
 }
 return {messages:visible,partial:partial||visible.length<list.length,localNewer:!!(r&&latest)}
}
module.exports={collect,messages,clean}
