'use strict'
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { DatabaseSync } = require('node:sqlite')
const {workerData} = require('node:worker_threads')
const home = workerData?.fixtureRoot || os.homedir(), codex = path.join(home,'.codex')
const unified = !workerData?.fixtureRoot && process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'Unify','userdata')
const useUnify = !!unified && fs.existsSync(path.join(unified,'statev2.sqlite'))
const t3 = useUnify ? unified : path.join(home,'.t3','userdata')
const workspaceFile=path.join(__dirname,'workspace.json')
const PROJECTS=12
/** The projects chosen on this PC. Anything malformed is left out, and nothing is ever added by itself. */
function chosen(value){
 const list=Array.isArray(value?.projects)?value.projects:[{path:value?.path}], out=[]
 for(const p of list){
 if(typeof p?.path!=='string'||!path.isAbsolute(p.path))continue
 const where=path.resolve(p.path)
 if(where===path.parse(where).root||out.some(x=>path.relative(x.path,where)===''))continue
 out.push({path:where,name:(typeof p.name==='string'?p.name.trim().slice(0,48):'')||path.basename(where)})
 }
 if(!out.length)throw Error('Select a project')
 return out.slice(0,PROJECTS)
}
// Read again on every collection, so a change on the PC applies without a restart.
const loadProjects=()=>workerData?.fixtureRoot?chosen({projects:workerData.fixtureProjects||[{path:path.join(home,'project')}]}):
 chosen(fs.existsSync(workspaceFile)?JSON.parse(fileText(workspaceFile)):{path:__dirname})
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
// Text that assistants and their tools place in a chat as if a person had typed it.
const injected=/^(?:# AGENTS\.md instructions\b|Another Claude session sent a message:\s*<|<(?:context|external_codex_apps_selected_page_part_\d+_of_\d+|external_browser_tabs|environment_context|permissions instructions|user_instructions|INSTRUCTIONS|system-reminder|turn_aborted|subagent_notification|task-notification|teammate-message|cross-session-message|agent-message|codex_internal_context|codex_delegation|hook_prompt|skill)[\s>])/i
// Codex agents write to each other through ordinary message records. Only their exact envelope counts.
function agentMail(s){
 if(/^Message Type: [A-Z_]+\r?\nTask name: [^\n]*\nSender: /.test(s))return true
 if(!s.startsWith('{')||!s.includes('"recipient"'))return false
 try{const m=JSON.parse(s);return [m.author,m.recipient].every(x=>typeof x==='string'&&/^\/root(?:\/|$)/.test(x))}catch{return false}
}
/** What a person should see of one message, or '' for internal traffic. Native logs also wrap other internal text in tags. */
function said(role,text){
 if(typeof text!=='string')return ''
 if(role!=='user')return agentMail(text.trim())?'':text
 const body=text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi,'').trim()
 return injected.test(body)||agentMail(body)?'':body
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
 // An attached image is wrapped in marker parts, which must not hide the text beside it.
 let body=b.content.filter(x=>(x?.type==='input_text'||x?.type==='output_text')&&typeof x.text==='string'&&!(b.role==='user'&&/^\s*<\/?image\b[^>]*>\s*$/.test(x.text))).map(x=>x.text).join('\n').trim()
 if(body.startsWith('<send_user_message_question_reply>')){try{body=JSON.parse(body.split('>')[1].split('<')[0]).map(x=>x.answer).join('\n')}catch{return}}
 body=said(b.role,body)
 if(!body)return
 data.messages.push({at,role:b.role,text:clean(body)})
 })
 if(data.status==='Running'&&Date.now()-row.at>300000)data.status='Quiet'
 return data
}
const {readJobs}=require('./jobs.cjs')
const beeJobs=projects=>readJobs(path.join(monitor,'jobs'),projects.map(p=>p.path),safeTool)
const claude=require('./claude.cjs'), claudeRoot=path.join(home,'.claude','projects'), claudeTools={tail,clean,safeTool,time,said}
const P='orchestration_v2_projection_'
/** Native sessions that belong to T3 subagents, in any project. They look like ordinary chats in the native logs. */
function t3Children(){
 const native="json_extract(b.payload_json,'$.nativeThreadRef.nativeId')"
 return new Set(readDB(path.join(t3,'statev2.sqlite'),q=>q(`
 SELECT DISTINCT ${native} AS native FROM ${P}provider_threads b
 JOIN (
   SELECT u.active_provider_thread_id AS id FROM ${P}threads u WHERE ${nestedThread}
   UNION SELECT u.active_provider_thread_id FROM ${P}subagents s JOIN ${P}threads u ON u.thread_id=s.child_thread_id
   UNION SELECT json_extract(payload_json,'$.providerThreadId') FROM ${P}subagents
 ) children ON children.id=b.provider_thread_id WHERE ${native} IS NOT NULL`)).map(x=>x.native))
}
// Match T3's isListedThreadLineage even before the subagent association arrives.
const nestedThread = "(json_extract(u.payload_json,'$.lineage.relationshipToParent') IS 'subagent' OR json_extract(u.payload_json,'$.lineage.sideChat') IS 1 OR json_extract(u.payload_json,'$.lineage.workflowStep') IS 1)"
function t3rows(project){
 const env=fileText(path.join(t3,'environment-id'))
 return readDB(path.join(t3,'statev2.sqlite'),query=>{
 const rows=query('SELECT u.thread_id AS id,u.title,u.updated_at AS stamp,u.default_provider AS provider, (SELECT status FROM '+P+'runs WHERE thread_id=u.thread_id ORDER BY ordinal DESC LIMIT 1) AS status, json_extract(b.payload_json,\'$.nativeThreadRef.nativeId\') AS native,u.created_at AS created,json_extract(u.payload_json,\'$.modelSelection\') AS choice,json_extract(b.payload_json,\'$.contextUsage.usedTokens\') AS used,json_extract(b.payload_json,\'$.contextUsage.maxTokens\') AS max FROM '+P+'threads u JOIN projection_projects p ON p.project_id=u.project_id LEFT JOIN '+P+'provider_threads b ON b.provider_thread_id=u.active_provider_thread_id WHERE p.workspace_root=? COLLATE NOCASE AND p.deleted_at IS NULL AND u.archived_at IS NULL AND u.deleted_at IS NULL AND NOT '+nestedThread+' AND NOT EXISTS(SELECT 1 FROM '+P+'subagents s WHERE s.child_thread_id=u.thread_id) ORDER BY u.updated_at DESC LIMIT 80',project)
 const allowed=rows.map(r=>r.id)
 const agents=allowed.length?query("SELECT s.status,s.updated_at AS stamp,s.thread_id AS parent,s.child_thread_id AS child,s.driver,json_extract(s.payload_json,'$.title') AS title FROM "+P+"subagents s WHERE s.thread_id IN ("+allowed.map(()=>'?').join(',')+") ORDER BY s.updated_at DESC LIMIT 120",...allowed):[]
 function attachTools(row,id){
 const items=id?query("SELECT updated_at,CASE WHEN type='dynamic_tool' THEN json_extract(payload_json,'$.toolName') ELSE type END AS tool FROM "+P+"turn_items WHERE thread_id=? AND type IN ('command_execution','file_change','dynamic_tool','web_search','subagent') ORDER BY updated_at DESC LIMIT 4",id):[]
 row.tools=items.map(x=>safeTool(x.tool))
 if(items.length&&time(items[0].updated_at)>time(row.stamp))row.stamp=items[0].updated_at
 }
 for(const a of agents)attachTools(a,a.child)
 for(const r of rows)attachTools(r,r.id)
 return {agents,rows:rows.map(r=>({...r,at:time(r.stamp),link:!useUnify&&uuid.test(env)&&/^[\w.:-]{1,160}$/.test(r.id)?'https://app.t3.codes/threads/'+env+'/'+encodeURIComponent(r.id):''}))}
 })
}
function localRows(project){
 return readDB(path.join(codex,'state_5.sqlite'),query=>{
 // Older Codex versions do not have every column.
 const columns=new Set(query('PRAGMA table_info(threads)').map(c=>c.name)), extra=['model','reasoning_effort','tokens_used','created_at'].map(c=>(columns.has(c)?c:'NULL')+' AS '+c).join(',')
 // Automatic reviews are stored like chats but are not conversations.
 const reviews=columns.has('source')?" AND NOT (agent_path IS NULL AND source LIKE '{\"subagent\"%')":''
 return query('SELECT id,rollout_path,updated_at*1000 AS at,CASE WHEN length(name)>0 THEN name ELSE title END AS title,agent_path,agent_nickname,'+extra+' FROM threads WHERE (cwd=? COLLATE NOCASE OR cwd=? COLLATE NOCASE) AND archived=0 AND (agent_path IS NOT NULL OR length(title)>0 OR length(name)>0)'+reviews+' ORDER BY updated_at DESC LIMIT 500',project,path.toNamespacedPath(project)).map(l=>({...l,title:said('user',l.title)}))
 })
}
function codexAgents(id){
 return readDB(path.join(codex,'state_5.sqlite'),query=>query('SELECT t.agent_path,t.agent_nickname,t.updated_at*1000 AS at,e.status FROM thread_spawn_edges e JOIN threads t ON t.id=e.child_thread_id WHERE e.parent_thread_id=? ORDER BY t.updated_at DESC LIMIT 40',id))
 .map(a=>({name:safeTool(a.agent_nickname||String(a.agent_path||'').split('/').pop())||'Subagent',detail:'Codex subagent',status:a.status==='closed'?'Completed':Date.now()-a.at>300000?'Quiet':'Running',at:a.at}))
}
function t3Agents(id){
 return readDB(path.join(t3,'statev2.sqlite'),query=>query("SELECT status,updated_at AS stamp,json_extract(payload_json,'$.title') AS title,json_extract(payload_json,'$.model') AS model FROM "+P+"subagents WHERE thread_id=? ORDER BY updated_at DESC LIMIT 40",id))
 .map(a=>({name:clean(a.title,90)||'Subagent',detail:clean(a.model,48),status:recent(a.status,time(a.stamp)),at:time(a.stamp)}))
}
function choiceOf(raw){
 let c;try{c=JSON.parse(raw)}catch{}
 const effort=Array.isArray(c?.options)?c.options.find(o=>o?.id==='effort'||o?.id==='reasoningEffort')?.value:''
 return {model:clean(c?.model,64),effort:clean(effort,24)}
}
// The last known T3 children are kept, so a busy T3 store does not make them appear as chats.
let cached, children=new Set()
function collect(){
 if(cached&&Date.now()-cached.at<5000)return cached
 const projects=loadProjects(), warnings=[], snapshot={at:Date.now(),projects:projects.map(p=>p.name),warnings,chats:[],agents:[],limits:[],usage:[]}, entries=new Map()
 let locals=[], remote={rows:[],agents:[]}, jobs=[], own=[]
 // One project at a time, so every row carries the project it was asked for.
 const each=(fn,warning)=>{try{return projects.flatMap(p=>fn(p.path).map(r=>({...r,project:p.name})))}catch{warnings.push(warning);return []}}
 locals=each(localRows,'Codex history unavailable')
 remote.rows=each(p=>{const found=t3rows(p);for(const row of found.rows)if(!row.native&&row.id.startsWith("import:"))row.native=row.id.split(":").at(-1);remote.agents.push(...found.agents.map(a=>({...a,project:projects.find(x=>x.path===p).name})));return found.rows},'T3 history unavailable')
 try{children=t3Children()}catch{if(!warnings.includes('T3 history unavailable'))warnings.push('T3 history unavailable')}
 const linked=new Set(remote.rows.map(r=>r.native).filter(Boolean))
 locals=locals.filter(l=>linked.has(l.id)||!children.has(l.id))
 own=each(p=>claude.sessions(claudeRoot,p,claudeTools,new Set([...linked,...children])),'Claude Code history unavailable')
 try{jobs=beeJobs(projects)}catch{warnings.push('RelayDesk unavailable')}
 function add(r,local){
 const id=(r?'t':'c')+(r||local).id
 const latest=local&&(!r||local.at>r.at+1000)
 const source=r?(useUnify?'Unify':'T3'):'Codex'
 const row={id,at:Math.max(r?.at||0,local?.at||0),title:clean(r?.title||local?.title,100)||'Untitled chat',source,project:(r||local).project,link:r?.link||'',status:safeTool(r?.status)}
 row.status=recent(row.status,row.at)
 entries.set(id,{r,local,latest})
 snapshot.chats.push(row)
 }
 for(const r of remote.rows)add(r,locals.find(x=>x.id===r.native))
 for(const l of locals.filter(x=>!x.agent_path&&!remote.rows.some(r=>r.native===x.id)).slice(0,60))add(null,l)
 for(const c of own){
 entries.set('a'+c.id,{own:c})
 snapshot.chats.push({id:'a'+c.id,at:c.at,title:c.title||'Untitled chat',source:'Claude Code',project:c.project,link:'',status:recent(c.status,c.at)})
 }
 snapshot.chats.sort(newest)
 for(const [i,c] of own.toSorted(newest).slice(0,20).entries()){
 const status=recent(c.status,c.at)
 if(i&&status!=='Running')continue
 snapshot.agents.push({name:'Claude Code',group:'Claude',project:c.project,detail:c.title,status,at:c.at,tools:c.tools})
 try{for(const a of claude.subagents(c.file,claudeTools).slice(0,8))snapshot.agents.push({...a,group:'Subagents',project:c.project,detail:'Claude Code · '+a.detail,status:recent(a.status,a.at),tools:[]})}catch{}
 }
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
 snapshot.agents.push({name:l.agent_path?safeTool(l.agent_nickname||l.agent_path.split('/').pop()):'Codex',detail:l.agent_path?'Codex subagent':clean(l.title,78),status:log.status,at:l.at,tools:log.tools,project:l.project,group:l.agent_path?'Subagents':'Codex'})
 }catch{if(l===selected[0])warnings.push('Latest Codex activity unavailable')}
 }
 for(const r of remote.rows){
 const group=r.provider==='claudeAgent'?'Claude':r.provider==='codex'?'Codex':'Other'
 const isBee=group==='Claude'
 if(!isBee&&(!r.status||['completed','failed','cancelled','interrupted'].includes(r.status)||selected.some(l=>l.id===r.native)))continue
 snapshot.agents.push({name:group+' · T3',group,project:r.project,detail:clean(r.title,84),status:recent(r.status,r.at),at:r.at,tools:r.tools})
 }
 for(const j of jobs.slice(0,25))snapshot.agents.push({name:j.name,group:'Claude',project:projects.find(p=>p.path===j.project)?.name,at:j.at,status:j.status,detail:(j.model||'Claude')+' · '+j.count+' calls',tools:j.tools})
 for(const j of jobs)for(const l of j.limits)if(!snapshot.limits.some(x=>x.name===l.name&&x.minutes===l.minutes))snapshot.limits.push(l)
 for(const a of remote.agents)snapshot.agents.push({name:clean(a.title,90)||'T3 agent',detail:'T3 · '+safeTool(a.driver),group:'Subagents',project:a.project,at:time(a.stamp),status:recent(a.status,time(a.stamp)),tools:a.tools})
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
 }catch{if(!useUnify)warnings.push('T3 usage cache unavailable')}
 return cached={at:Date.now(),snapshot,entries}
}
function messages(id){
 const entry=collect().entries.get(id)
 if(!entry)return null
 const {r,local,latest,own}=entry
 let list=[],partial=false,agents=[],info={}
 // Details are extra. A chat still opens when they cannot be read.
 const extras=fn=>{try{agents=fn()}catch{}}
 if(own){
 const log=claude.open(own.file,claudeTools);list=log.messages;partial=log.partial
 info={model:clean(log.model,64),effort:clean(log.effort,24),used:log.used,tokens:log.tokens,started:log.started}
 extras(()=>claude.subagents(own.file,claudeTools).map(a=>({...a,status:recent(a.status,a.at)})))
 }else if(r){
 info={...choiceOf(r.choice),used:numeric(r.used),max:numeric(r.max),started:time(r.created)}
 extras(()=>t3Agents(r.id))
 }else{
 info={model:clean(local.model,64),effort:clean(local.reasoning_effort,24),tokens:numeric(local.tokens_used),started:numeric(local.created_at)*1000}
 extras(()=>codexAgents(local.id))
 }
 if(r){
 // T3 decides what belongs to its chats. A newer native log also holds internal traffic, so it only sets localNewer.
 const rows=readDB(path.join(t3,'statev2.sqlite'),q=>q(`
 SELECT role,created_at AS stamp,CASE WHEN length(payload_json)<=600000 THEN json_extract(payload_json,'$.text') ELSE '[large message omitted]' END AS body
 FROM ${P}messages WHERE thread_id=? AND role IN ('assistant','user')
 AND (role!='user' OR COALESCE(json_extract(payload_json,'$.createdBy'),'user') NOT IN ('agent','system'))
 AND json_extract(payload_json,'$.senderThreadId') IS NULL
 AND json_extract(payload_json,'$.linkedSender') IS NULL
 AND json_extract(payload_json,'$.idleCompaction') IS NULL
 AND json_extract(payload_json,'$.delegatedCompletion') IS NULL
 AND json_extract(payload_json,'$.workflowScript') IS NOT 1
 ORDER BY created_at DESC LIMIT 101`,r.id)).reverse()
 partial=rows.length>100
 list=rows.filter(x=>!x.body||said(x.role,x.body)).map(x=>({role:x.role,at:time(x.stamp),text:clean(said(x.role,x.body))}))
 }else if(local){
 const log=codexLog(local,true);list=log.messages;partial=log.partial
 }
 let bytes=0,visible=[]
 for(const m of list.slice(-100).reverse()){
 bytes+=Buffer.byteLength(m.text)
 if(bytes>160000)break
 visible.unshift(m)
 }
 return {messages:visible,partial:partial||visible.length<list.length,localNewer:!!(r&&latest),info:{...info,project:(own||r||local).project},agents}
}
module.exports={collect,messages,clean,chosen}
