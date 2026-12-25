'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {DatabaseSync}=require('node:sqlite')
const {randomUUID}=require('node:crypto')
const {clean,chosen}=require('./data.cjs')
const {readJobs}=require('./jobs.cjs')
const {createCollector}=require('./collector.cjs')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'relaydesk-test-'))
const project=path.join(tmp,'project'),jobs=path.join(tmp,'jobs')
function event(type,fields){return JSON.stringify({type,...fields})+'\n'}
const init=cwd=>event('system',{subtype:'init',cwd,model:'mock'})
const action=event('assistant',{message:{content:[{type:'tool_use',name:'Read',input:{file:'private'}}]}})
async function test(){
 const {validLease}=require('./route-guard.cjs')
 const lease=path.join(tmp,'lease')
 fs.writeFileSync(lease,process.pid+':'+process.pid)
 assert(validLease(lease,process.pid,process.pid))
 assert(!validLease(lease,process.pid,process.pid,Date.now()+17000))
 assert(!validLease(lease,0,process.pid))
 fs.unlinkSync(lease)
 assert(!validLease(lease,process.pid,process.pid))
 const secret='HiddenSample1234567'
 for(const ex of ['Authorization: Bearer '+secret,'Authorization: Basic '+secret,
 '{"api_key":"'+secret+'"}','DATABASE_PASSWORD='+secret,'ACCESS_TOKEN='+secret,
 'Bearer '+secret,'eyJhbGciOi.fake.'+secret,'.ROBLOSECURITY='+secret,'x-api-key: '+secret,
 'github_pat_'+secret,'https://host/?secret='+secret,'sk-'+secret,'token: "'+secret+'"',
 '-----BEGIN PRIVATE KEY-----'+secret+'-----END PRIVATE KEY-----']){
 assert(!clean(ex).includes(secret),'Redaction failed')
 }
 assert(!clean('token='+secret,13).includes('Hidden'))
 assert.equal(clean('normal words'),'normal words')
 fs.mkdirSync(jobs);fs.mkdirSync(project)
 const log=path.join(jobs,'job.jsonl'),stats={}
 fs.writeFileSync(log,init(project)+action+event('rate_limit_event',{rate_limit_info:{unifiedWindows:{five_hour:{utilization:0.1,resetsAt:300}}}}))
 fs.writeFileSync(path.join(jobs,'other.jsonl'),init(tmp)+action)
 const scan=(list=[project])=>readJobs(jobs,list,clean,stats)
 const first=scan()
 assert.equal(first.length,1);assert.equal(first[0].count,1);assert.equal(first[0].limits.length,0)
 scan();assert.equal(stats.bytes,0)
 fs.appendFileSync(log,action);assert.equal(scan()[0].count,2);assert.equal(stats.bytes,Buffer.byteLength(action))
 assert.deepEqual(scan([project,tmp]).map(r=>r.project).sort(),[tmp,project].sort());assert.equal(scan().length,1,'a removed project disappears')
 fs.writeFileSync(log,init(tmp));assert.equal(scan().length,0)
 const big=event('note',{text:'x'.repeat(30000)}).repeat(30)
 for(let n=0;n<13;n++)fs.writeFileSync(path.join(jobs,n+'.jsonl'),init(project)+big)
 scan();assert(stats.bytes<=4*1024*1024)
 console.log('Redaction, workspace filtering, incremental job reads and scan limits passed')
 const codex=path.join(tmp,'.codex'),dir=path.join(codex,'sessions','2026','12','22')
 fs.mkdirSync(dir,{recursive:true})
 const db=new DatabaseSync(path.join(codex,'state_5.sqlite'))
 db.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, updated_at INTEGER, title TEXT, agent_path TEXT, agent_nickname TEXT, archived INTEGER, cwd TEXT, name TEXT)')
 for(const cwd of [tmp,project]){
 const id=randomUUID()
 const file=path.join(dir,'rollout-2026-12-22T08-22-33-'+id+'.jsonl')
 const stamp=new Date().toISOString()
 const msg=(role,text)=>event('response_item',{timestamp:stamp,payload:{type:'message',role,content:[{type:'input_text',text}]}})
 fs.writeFileSync(file,msg('developer',secret)+msg('user','<context>hidden</context>')+msg('user','Hello')+msg('assistant','Authorization: Bearer '+secret))
 db.prepare('INSERT INTO threads VALUES (?,?,?,?,NULL,NULL,0,?,NULL)').run(id,file,Math.floor(Date.now()/1000),'test',cwd)
 }
 db.close()
 const reader=createCollector(tmp)
 try{
 const {snapshot}=await reader.collect()
 assert.equal(snapshot.chats.length,1)
 assert.equal(snapshot.chats[0].title,'test')
 assert.equal(await reader.messages('not-an-id'),null)
 const {messages}=await reader.messages(snapshot.chats[0].id)
 assert.equal(messages.length,2);assert.equal(messages[0].text,'Hello')
 assert(!JSON.stringify(messages).includes(secret))
 console.log('Isolated worker, fixture-only chat history and role filtering passed')
 }finally{await reader.stop()}
 await claudeAndT3(secret)
}
// Claude Code logs, a T3 store and two chosen projects.
async function claudeAndT3(secret){
 assert.deepEqual(chosen({path:project}),[{path:project,name:'project'}])
 assert.deepEqual(chosen({projects:[{path:project,name:' Main '},{path:project+path.sep},{path:'relative'},{path:path.parse(project).root},{path:7},null,{path:tmp}]}).map(p=>p.name),['Main',path.basename(tmp)])
 for(const bad of [{},{projects:[]},{projects:[{path:'..'}]},null])assert.throws(()=>chosen(bad))

 const now=Date.now(), at=ago=>new Date(now-ago).toISOString(), second=path.join(tmp,'second'), hidden=path.join(tmp,'pro.ject');fs.mkdirSync(second)
 const encode=p=>path.join(tmp,'.claude','projects',p.replace(/[^a-zA-Z0-9]/g,'-'))
 const record=(type,content,more={})=>event(type,{timestamp:at(4000),cwd:project,entrypoint:'cli',message:{role:type,content,...more.message},...more,...(more.message?{message:{role:type,content,...more.message}}:{})})
 const reply=(id,content,stop,n)=>record('assistant',content,{effort:'high',message:{id,model:'mock-claude',stop_reason:stop,usage:{input_tokens:n,cache_read_input_tokens:100,cache_creation_input_tokens:0,output_tokens:10}}})
 const save=(cwd,body,id=randomUUID())=>{fs.mkdirSync(encode(cwd),{recursive:true});fs.writeFileSync(path.join(encode(cwd),id+'.jsonl'),body);return id}
 const main=save(project,event('api-request-blob',{message:{role:'user',content:[{type:'text',text:'BLOB-FIELD'}]}})
 +record('user','Please check the build')+record('user','<system-reminder>TAG-FIELD</system-reminder>')+record('user','META-FIELD',{isMeta:true})+record('user','SIDE-FIELD',{isSidechain:true})
 +record('assistant',[{type:'text',text:'SIDEREPLY-FIELD'}],{isSidechain:true})+record('user',[{type:'tool_result',content:'RESULT-FIELD'},{type:'text',text:'SIBLING-FIELD'}])
 +record('user','OUTPUT-FIELD',{toolUseResult:{ok:true}})+record('user','PEER-FIELD',{origin:{kind:'peer'}})
 +record('user','Another Claude session sent a message:\n<cross-session-message>SESSION-FIELD</cross-session-message>')
 +record('user','Also run lint\n<system-reminder>TAIL-FIELD</system-reminder>',{origin:{kind:'human'}})
 +reply('m1',[{type:'thinking',thinking:'THOUGHT-FIELD'}],'tool_use',1)+reply('m1',[{type:'tool_use',name:'Read',input:{file:'INPUT-FIELD'}}],'tool_use',1)
 +record('user',[{type:'tool_result',content:'RESULT-FIELD'}])+reply('m2',[{type:'text',text:'Done. token='+secret}],'end_turn',5)
 +event('custom-title',{customTitle:'Build check'}))
 const subs=path.join(encode(project),main,'subagents');fs.mkdirSync(subs,{recursive:true})
 for(const [name,meta] of [['agent-a1',{description:'Look around',agentType:'Explore',model:'mock',finished:true}],['agent-a2',{description:'Still going',agentType:'Plan',finished:false}]]){fs.writeFileSync(path.join(subs,name+'.meta.json'),JSON.stringify(meta));fs.writeFileSync(path.join(subs,name+'.jsonl'),'')}
 fs.writeFileSync(path.join(subs,'agent-a3.meta.json'),'{');fs.writeFileSync(path.join(subs,'agent-a3.jsonl'),'')
 const stopped=save(project,record('user','Try this')+record('user',[{type:'text',text:'[Request interrupted by user]'}])+event('last-prompt',{lastPrompt:'Try this'})+event('last-prompt',{lastPrompt:'<task-notification>LAST-FIELD</task-notification>'}))
 save(project,record('user','SIDEONLY-FIELD',{isSidechain:true}))
 const claudeChild=save(project,record('user','T3CHILD-FIELD'))
 const viaT3=save(project,record('user','T3-OWNED',{entrypoint:'t3-code'})), native=save(project,record('user','T3-NATIVE'))
 // Shares a folder name with the project, but was launched somewhere else.
 assert.equal(encode(hidden),encode(path.join(tmp,'pro-ject')))
 const alike=save(project,record('user','OTHER-PLACE',{cwd:hidden})), unlisted=save(hidden,record('user','OTHER-PLACE',{cwd:hidden}))
 const other=save(second,record('user','Second project',{cwd:second}))

 const codex=path.join(tmp,'.codex'), state=new DatabaseSync(path.join(codex,'state_5.sqlite'))
 const item=payload=>event('response_item',{timestamp:at(3000),payload}), part=text=>({type:'input_text',text})
 const line=(role,...parts)=>item({type:'message',role,content:parts.map(p=>typeof p==='string'?part(p):p)})
 const rollout=(title,body)=>{
 const id=randomUUID(), file=path.join(codex,'sessions','2026','12','22','rollout-2026-12-22T09-00-00-'+id+'.jsonl');fs.writeFileSync(file,body)
 state.prepare('INSERT INTO threads VALUES (?,?,?,?,NULL,NULL,0,?,NULL)').run(id,file,Math.floor(now/1000),title,project);return id
 }
 const plainCodex=rollout('Codex chat',line('user','# AGENTS.md instructions for here\nRULES-FIELD')+line('user','<subagent_notification>NOTIFY-FIELD</subagent_notification>')
 +line('user','<image name=[Image #1]>',{type:'input_image',image_url:'IMAGE-FIELD'},'</image>','What is in this picture?')
 +line('assistant',JSON.stringify({author:'/root',recipient:'/root/helper',other_recipients:[],content:'JSONMAIL-FIELD',trigger_turn:true}))
 +line('assistant','Message Type: NEW_TASK\nTask name: /root/helper\nSender: /root\nPayload:\nMAIL-FIELD')
 +item({type:'agent_message',author:'/root/helper',recipient:'/root',content:[part('AGENTITEM-FIELD')]})+event('event_msg',{timestamp:at(3000),payload:{type:'agent_message',message:'EVENT-FIELD'}})
 +line('assistant','{"author":"Kim","recipient":"Sam"}')+line('user','<div>help</div>')+line('user','# AGENTS.md is missing, please write one'))
 const codexNative=rollout('Native copy',line('user','Question')+line('assistant','NATIVEONLY-FIELD')), codexChild=rollout('MIRROR-FIELD',line('user','DELEGATED-FIELD'))
 const promptTitle=rollout('<environment_context>TITLE-FIELD</environment_context>',line('user','Hello again'));state.close()

 const t3=path.join(tmp,'.t3','userdata'), P='orchestration_v2_projection_';fs.mkdirSync(t3,{recursive:true});fs.writeFileSync(path.join(t3,'environment-id'),randomUUID())
 const db=new DatabaseSync(path.join(t3,'statev2.sqlite'))
 db.exec('CREATE TABLE projection_projects (project_id,workspace_root,deleted_at);CREATE TABLE '+P+'threads (thread_id,project_id,title,default_provider,active_provider_thread_id,created_at,updated_at,archived_at,deleted_at,payload_json);CREATE TABLE '+P+'runs (thread_id,ordinal,status);CREATE TABLE '+P+'provider_threads (provider_thread_id,payload_json);CREATE TABLE '+P+'subagents (thread_id,child_thread_id,status,updated_at,driver,payload_json);CREATE TABLE '+P+'turn_items (thread_id,type,updated_at,payload_json);CREATE TABLE '+P+'messages (thread_id,role,created_at,payload_json)')
 const add=(table,...values)=>db.prepare('INSERT INTO '+table+' VALUES ('+values.map(()=>'?').join(',')+')').run(...values)
 add('projection_projects','p1',project,null);add('projection_projects','p2',hidden,null)
 const choice=JSON.stringify({modelSelection:{model:'mock-model',options:[{id:'effort',value:'high'}]}})
 add(P+'threads','one','p1','T3 chat','claudeAgent','link',at(90000),at(1000),null,null,choice);add(P+'threads','two','p2','OTHER-PLACE','codex',null,at(1),at(1),null,null,choice);add(P+'threads','child','p1','Child','claudeAgent',null,at(1),at(1),null,null,choice)
 add(P+'runs','one',1,'running');add(P+'provider_threads','link',JSON.stringify({nativeThreadRef:{nativeId:native},contextUsage:{usedTokens:500,maxTokens:2000}}))
 add(P+'subagents','one','child','completed',at(2000),'claudeAgent',JSON.stringify({title:'Child task',model:'mock-child',prompt:'PROMPT-FIELD'}))
 add(P+'messages','one','user',at(3000),JSON.stringify({text:'Hello from T3'}))
 // A T3 chat whose native Codex log is newer, with one child linked through its thread and one through the subagent record.
 for(const [id,lineage] of Object.entries({orphan:{relationshipToParent:'subagent'},side:{sideChat:true},step:{workflowStep:true}}))
 add(P+'threads',id,'p1','Hidden task','codex',null,at(1),at(1),null,null,JSON.stringify({lineage}))
 for(const meta of [{senderThreadId:'kid'},{linkedSender:{}},{idleCompaction:{}},{delegatedCompletion:{}},{workflowScript:true}])
 add(P+'messages','mixed','user',at(74000),JSON.stringify({text:'INTERNAL-FIELD',...meta}))
 add(P+'threads','mixed','p1','Mixed chat','codex','link2',at(90000),at(60000),null,null,choice);add(P+'threads','kid','p1','Kid','codex','link3',at(1),at(1),null,null,choice)
 for(const [link,nativeId] of [['link2',codexNative],['link3',codexChild],['link4',claudeChild]])add(P+'provider_threads',link,JSON.stringify({nativeThreadRef:{nativeId}}))
 add(P+'subagents','mixed','kid','completed',at(70000),'codex',JSON.stringify({title:'First kid'}));add(P+'subagents','mixed',null,'completed',at(71000),'claudeAgent',JSON.stringify({title:'Second kid',providerThreadId:'link4'}))
 for(const [ago,role,text,createdBy] of [[80000,'user','Question','user'],[79000,'user','AGENT-FIELD','agent'],[78000,'user','SYSTEM-FIELD','system'],[77000,'user','<task-notification>TASK-FIELD</task-notification>','user'],[76000,'assistant','Projected answer','agent'],[75000,'user','<div> is not centred']])add(P+'messages','mixed',role,at(ago),JSON.stringify({text,createdBy}))
 db.close()

 const reader=createCollector(tmp,[{path:project,name:'Main'},{path:second,name:'Second'}])
 try{
 const {snapshot}=await reader.collect(), chat=id=>snapshot.chats.find(c=>c.id===id), raw=JSON.stringify(snapshot)
 assert.deepEqual(snapshot.projects,['Main','Second'])
 assert.deepEqual(snapshot.chats.map(c=>c.id).filter(id=>!id.startsWith('c')).sort(),['a'+main,'a'+stopped,'a'+other,'tone','tmixed'].sort())
 assert(chat('c'+plainCodex),'an ordinary Codex chat stays');assert.equal(chat('c'+promptTitle).title,'Untitled chat')
 for(const id of [viaT3,native,alike,unlisted,claudeChild,codexChild,codexNative])assert(!raw.includes(id));assert(!raw.includes('OTHER-PLACE'))
 assert.deepEqual([chat('a'+main).title,chat('a'+main).status,chat('a'+main).project,chat('a'+main).source],['Build check','Completed','Main','Claude Code'])
 assert.deepEqual([chat('a'+stopped).title,chat('a'+stopped).status],['Try this','Stopped']);assert.equal(chat('a'+other).project,'Second');assert.equal(chat('tone').project,'Main')
 const d=await reader.messages('a'+main), text=JSON.stringify(d)
 assert.deepEqual(d.messages.map(m=>m.role),['user','user','assistant']);assert.deepEqual(d.messages.slice(0,2).map(m=>m.text),['Please check the build','Also run lint']);assert(!text.includes(secret));assert(!/[A-Z0-9]+-FIELD/.test(text+raw),'only visible messages leave')
 // m1 is written twice and counted once: 111 + 115.
 assert.deepEqual({...d.info,started:0},{model:'mock-claude',effort:'high',used:115,tokens:226,started:0,project:'Main'});assert(d.info.started>0)
 assert.deepEqual(d.agents.map(a=>[a.name,a.status]).sort(),[['Look around','Completed'],['Still going','Running']])
 const v=await reader.messages('tone');assert.equal(v.messages[0].text,'Hello from T3')
 assert.deepEqual([v.info.model,v.info.effort,v.info.used,v.info.max],['mock-model','high',500,2000]);assert.deepEqual(v.agents.map(a=>[a.name,a.detail]),[['Child task','mock-child']]);assert(!JSON.stringify(v).includes('PROMPT-FIELD'))
 const mixed=await reader.messages('tmixed');assert.deepEqual(mixed.messages.map(m=>m.text),['Question','Projected answer','<div> is not centred'],'T3 decides even when the native log is newer');assert.equal(mixed.localNewer,true)
 const c=await reader.messages('c'+plainCodex);assert.deepEqual(c.messages.map(m=>m.text),['What is in this picture?','{"author":"Kim","recipient":"Sam"}','<div>help</div>','# AGENTS.md is missing, please write one']);assert(!/[A-Z0-9]+-FIELD/.test(JSON.stringify([mixed,c])))
 for(const id of ['a'+claudeChild,'c'+codexChild,'c'+codexNative])assert.equal(await reader.messages(id),null)
 assert.equal(await reader.messages('a'+alike),null);assert.equal(await reader.messages('a../../x'),null)
 console.log('Chosen projects, Claude Code sessions, T3 details and look-alike folders passed')
 }finally{await reader.stop()}
}
test().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('relaydesk-test-'))fs.rmSync(tmp,{recursive:true,force:true})
})
