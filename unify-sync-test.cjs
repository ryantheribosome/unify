'use strict'
// Invented projects and chats in a temporary folder. No real profile, account, app or network is used.
// Set UNIFY_SYNC_TOOLS=1 to repeat the main check with the installed Codex and the Claude SDK on the same invented data.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
if(process.argv[2]==='fake-codex')return fakeCodex(process.argv[3])
if(process.argv[2]==='fake-claude')return fakeClaude(process.argv[3])
const {test}=require('node:test'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process')
const {DatabaseSync}=require('node:sqlite')
const sync=require('./UnifySync.cjs')
const id=n=>'01990000-0000-7000-8000-'+String(n).padStart(12,'0')
const day=n=>new Date(Date.UTC(2026,0,n)).toISOString()
const folderOf=dir=>dir.replace(/[^a-zA-Z0-9]/g,'-')

// Behaves like the parts of the app-server that the sync uses, with its state in one file.
function fakeCodex(file){
 const load=()=>JSON.parse(fs.readFileSync(file,'utf8')), save=s=>fs.writeFileSync(file,JSON.stringify(s))
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line), s=load();s.calls.push({method:m.method,params:m.params});s.env=Object.keys(process.env);save(s)
  if(m.id===undefined)return
  const reply=result=>process.stdout.write(JSON.stringify({id:m.id,result})+'\n'), refuse=message=>process.stdout.write(JSON.stringify({id:m.id,error:{code:-32600,message}})+'\n')
  const q=m.params, thread=s.threads.find(t=>t.id===q.threadId)
  if(s.dieOn===m.method)process.exit(1)
  if(m.method==='initialize')return reply({codexHome:s.home||process.env.CODEX_HOME})
  if(m.method.startsWith('project/')&&s.noProjects)return refuse('unknown variant')
  if(m.method==='project/list'){const at=Number(q.cursor||0);return reply({data:s.projects.slice(at,at+1),nextCursor:at+1<s.projects.length?String(at+1):null})}
  if(m.method==='project/create'){
   if(s.deletedKeys?.includes(q.idempotencyKey))return refuse('idempotency key refers to deleted project: x')
   const project={id:'cp'+(s.projects.length+1),name:q.name,roots:q.roots};s.projects.push(project);save(s);return reply({project})
  }
  if(m.method==='thread/list')return reply({data:s.threads.filter(t=>!t.unindexed&&q.includedThreadIds.includes(t.id)&&!!t.archived===q.archived).map(({archived,...t})=>t),nextCursor:null})
  if(m.method==='thread/read')return thread?reply({thread:{...thread,unindexed:undefined}}):refuse('thread not loaded')
  if(m.method==='thread/name/set'){if(thread.locked)return refuse('locked');thread.name=q.name;save(s);return reply({})}
  if(m.method==='thread/metadata/update'){thread.projectId=q.projectId;save(s);return reply({thread})}
  refuse('unexpected '+m.method)
 }).on('close',()=>process.exit(0))
}
function fakeClaude(file){
 fs.appendFileSync(file,JSON.stringify({args:process.argv.slice(4),cwd:process.cwd(),env:Object.keys(process.env)})+'\n')
 process.exit(fs.existsSync(file+'.refuse')?1:0)
}
// Follows the SDK's documented behavior: a rename appends one custom-title entry.
const fakeSdk=home=>{
 const find=sid=>fs.readdirSync(path.join(home,'projects')).map(d=>path.join(home,'projects',d,sid+'.jsonl')).find(f=>fs.existsSync(f))
 return async()=>({
  async getSessionInfo(sid){
   const file=find(sid);if(!file)return
   const rows=fs.readFileSync(file,'utf8').trim().split('\n').map(x=>JSON.parse(x)), info={sessionId:sid,summary:'First prompt',cwd:rows[0].cwd}
   for(const r of rows){if(r.type==='custom-title')info.customTitle=r.customTitle;if(r.type==='archived')info.archived=true}
   return info
  },
  async renameSession(sid,title){fs.appendFileSync(find(sid),JSON.stringify({type:'custom-title',customTitle:title,sessionId:sid})+'\n')}
 })
}

function setup(t){
 const home=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'unify-sync-'))), local=path.join(home,'AppData','Local'), data=path.join(local,'Unify','userdata')
 for(const dir of [data,path.join(home,'.codex'),path.join(home,'.claude','projects')])fs.mkdirSync(dir,{recursive:true})
 const db=new DatabaseSync(path.join(data,'statev2.sqlite')), P='orchestration_v2_projection_'
 t.after(()=>{db.close();fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100})})
 db.exec(`CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY,title TEXT,workspace_root TEXT,created_at TEXT,deleted_at TEXT,archived_at TEXT);
  CREATE TABLE ${P}threads(thread_id TEXT PRIMARY KEY,project_id TEXT,title TEXT,default_provider TEXT,active_provider_thread_id TEXT,updated_at TEXT,archived_at TEXT,deleted_at TEXT,payload_json TEXT);
  CREATE TABLE ${P}runs(run_id TEXT PRIMARY KEY,thread_id TEXT,ordinal INTEGER,status TEXT);
  CREATE TABLE ${P}provider_threads(provider_thread_id TEXT PRIMARY KEY,payload_json TEXT);
  CREATE TABLE ${P}subagents(subagent_id TEXT PRIMARY KEY,thread_id TEXT,child_thread_id TEXT)`)
 const codexFile=path.join(home,'codex-state.json'), claudeLog=path.join(home,'claude-calls.log')
 const state=()=>JSON.parse(fs.readFileSync(codexFile,'utf8')), setState=change=>{const s=state();change(s);fs.writeFileSync(codexFile,JSON.stringify(s))}
 fs.writeFileSync(codexFile,JSON.stringify({calls:[],projects:[],threads:[]}))
 const env={LOCALAPPDATA:local,USERPROFILE:home,SystemRoot:process.env.SystemRoot,Path:'',OPENAI_API_KEY:'x',ANTHROPIC_API_KEY:'x',CLAUDE_CODE_SESSION_ID:'x',T3CODE_HOME:'x'}
 const ctx={...sync.context({env,home}),codexCommand:[process.execPath,__filename,'fake-codex',codexFile],claudeCommand:[process.execPath,__filename,'fake-claude',claudeLog],loadSdk:fakeSdk(path.join(home,'.claude')),patience:8000}
 const folder=(...parts)=>{const dir=path.join(home,...parts);fs.mkdirSync(dir,{recursive:true});return dir}
 const world={home,db,ctx,env,state,setState,claudeLog,folder,
  project(pid,title,root,more={}){db.prepare('INSERT INTO projection_projects VALUES(?,?,?,?,?,?)').run(pid,title,root,day(1),more.deleted??null,more.archived??null)},
  // Adds a chat to Unify, and its matching native record unless `native` says otherwise.
  chat(n,pid,driver,title,more={}){
   const thread=more.thread??'thread-'+n, sid=id(n), at=day(n%28+1), cwd=more.cwd??world.folder('work','a')
   db.prepare(`INSERT INTO ${P}threads VALUES(?,?,?,?,?,?,?,?,?)`).run(thread,pid,title,driver,'pt-'+n,at,more.archived??null,more.deleted??null,JSON.stringify({lineage:more.lineage??{}}))
   if(more.provider!==false)db.prepare(`INSERT INTO ${P}provider_threads VALUES(?,?)`).run('pt-'+n,JSON.stringify({driver,providerInstanceId:more.instance??driver,nativeThreadRef:more.unstarted?null:{nativeId:sid}}))
   if(more.status)db.prepare(`INSERT INTO ${P}runs VALUES(?,?,1,?)`).run('run-'+n,thread,more.status)
   if(more.native===false)return
   if(driver==='codex')setState(s=>s.threads.push({id:sid,name:null,projectId:null,cwd,...more.native}))
   if(driver==='claudeAgent')world.session(sid,cwd,at,more.native?.rows)
  },
  file:(sid,cwd=path.join(home,'work','a'))=>path.join(home,'.claude','projects',folderOf(cwd),sid+'.jsonl'),
  session(sid,cwd,at,rows=[]){
   const file=world.file(sid,cwd);fs.mkdirSync(path.dirname(file),{recursive:true})
   const first={type:'user',uuid:sid,parentUuid:null,isSidechain:false,sessionId:sid,cwd,version:'2.1.0',entrypoint:'t3-code',timestamp:at,message:{role:'user',content:'First prompt'}}
   fs.writeFileSync(file,[first,...rows].map(r=>JSON.stringify(r)+'\n').join(''));fs.utimesSync(file,new Date(at),new Date(at))
  },
  rename:(n,title)=>db.prepare(`UPDATE ${P}threads SET title=? WHERE thread_id=?`).run(title,'thread-'+n),
  apply:async()=>(await sync.run('apply',ctx)).result}
 return world
}
const changes=w=>w.state().calls.filter(c=>c.method&&!/^(?:initialized?|project\/list|thread\/list|thread\/read)$/.test(c.method))

test('new projects and chats reach both apps, and the source histories stay as they were',async t=>{
 const w=setup(t), a=w.folder('work','a'), b=w.folder('work','b'), tree=w.folder('trees','a-1')
 w.project('pa','Alpha',a);w.project('pb','Beta','\\\\?\\'+b)
 w.chat(1,'pa','codex','Build the importer');w.chat(2,'pa','codex','Worktree chat',{cwd:tree,native:{unindexed:true}});w.chat(3,'pa','claudeAgent','Review the café ✓')
 const before=fs.readFileSync(w.file(id(3)),'utf8'), time=fs.statSync(w.file(id(3))).mtimeMs, saved=fs.readFileSync(path.join(w.ctx.base,'userdata','statev2.sqlite'))
 assert.deepEqual((await sync.run('preview',w.ctx)).preview,{projects:2,codex:2,claude:1,skipped:{working:0,otherAssistants:0,otherProfiles:0},total:{projects:2,codex:2,claude:1}})
 assert.equal(w.state().calls.length,0,'looking changes nothing and starts nothing');assert(!fs.existsSync(w.ctx.ledger))
 const {codex,claude}=await w.apply(), s=w.state()
 assert.deepEqual(codex.projects,{added:2,present:0,removed:0,failed:0});assert.equal(codex.chats.updated,2);assert.equal(codex.latest,id(2))
 assert.deepEqual(s.projects.map(p=>[p.name,p.roots[0].path]),[['Alpha',a],['Beta',b]])
 assert.deepEqual(s.threads.map(x=>[x.name,x.projectId]),[['Build the importer','cp1'],['Worktree chat','cp1']])
 assert.equal(claude.chats.updated,1);assert.deepEqual(claude.desktop,[{id:id(3),title:'Review the café ✓',project:'Alpha'}]);assert.deepEqual(claude.projects,[{id:'pb',name:'Beta'}])
 const after=fs.readFileSync(w.file(id(3)),'utf8')
 assert(after.startsWith(before));assert.equal(after.slice(before.length).trim().split('\n').length,1);assert.equal(fs.statSync(w.file(id(3))).mtimeMs,time,'an old chat keeps its place in the list')
 assert.deepEqual(fs.readFileSync(path.join(w.ctx.base,'userdata','statev2.sqlite')),saved,'the Unify database is only read')
 assert(!fs.readFileSync(w.ctx.ledger,'utf8').includes('importer'),'the record holds no titles')
 // Nothing to do the second time.
 const done=changes(w).length, second=await w.apply()
 assert.equal(changes(w).length,done);assert.equal(second.codex.projects.present,2);assert.equal(second.codex.chats.current,2);assert.equal(second.claude.chats.current,1)
 assert.equal(fs.readFileSync(w.file(id(3)),'utf8'),after)
 const {preview}=await sync.run('preview',w.ctx);assert.deepEqual([preview.projects,preview.codex,preview.claude],[0,0,0])
})

test('names and choices made in Codex or Claude Code win',async t=>{
 const w=setup(t);w.project('pa','Alpha',w.folder('work','a'));w.project('pb','Beta',w.folder('work','b'))
 w.setState(s=>s.projects.push({id:'mine',name:'My own name',roots:[{path:path.join(w.home,'WORK','A')}]}))
 w.chat(1,'pa','codex','Unify name',{native:{name:'My Codex name',projectId:'elsewhere'}})
 w.chat(2,'pa','codex','Old');w.chat(3,'pa','codex','Put away',{native:{archived:true}});w.chat(4,'pa','codex','Expired',{native:false})
 w.chat(5,'pa','claudeAgent','Unify name',{native:{rows:[{type:'custom-title',customTitle:'My Claude name'}]}})
 w.chat(6,'pa','claudeAgent','Old');w.chat(7,'pa','claudeAgent','Put away',{native:{rows:[{type:'archived'}]}});w.chat(8,'pa','claudeAgent','Expired',{native:false})
 const first=await w.apply()
 assert.deepEqual(first.codex.projects,{added:1,present:1,removed:0,failed:0});assert.equal(w.state().projects[0].name,'My own name')
 assert.deepEqual(first.codex.chats,{updated:1,current:0,kept:1,archived:1,missing:1,failed:0});assert.deepEqual(first.claude.chats,{updated:1,current:0,kept:1,archived:1,missing:1,failed:0})
 assert.equal(w.state().threads[0].name,'My Codex name');assert.equal(w.state().threads[0].projectId,'elsewhere')
 // A name that the sync wrote follows Unify, until the user changes it in the app.
 w.rename(2,'New');w.rename(6,'New')
 assert.equal((await sync.run('preview',w.ctx)).preview.codex,1)
 await w.apply();assert.equal(w.state().threads[1].name,'New');assert.match(fs.readFileSync(w.file(id(6)),'utf8'),/"New"/)
 w.setState(s=>{s.threads[1].name='Mine now';s.threads[1].projectId=null;s.projects=s.projects.filter(p=>p.id==='mine')});w.rename(2,'Newer')
 const last=await w.apply()
 assert.equal(w.state().threads[1].name,'Mine now');assert.equal(w.state().threads[1].projectId,null,'a chat taken out of its project stays out')
 assert.equal(last.codex.projects.removed,1);assert.equal(w.state().projects.length,1,'a removed project stays removed')
})

test('only real chats and folders are offered',async t=>{
 const w=setup(t), a=w.folder('work','a')
 w.project('pa','Alpha',a);w.project('gone','Gone',a,{deleted:day(2)});w.project('stored','Stored',a,{archived:day(2)})
 w.project('home','Home',w.home);w.project('root','Root','C:\\');w.project('share','Share','\\\\server\\share');w.project('none','None',path.join(w.home,'absent'))
 w.project('loose','Loose',w.folder('Documents','Codex','2026-01-01'));w.project('files','Files',w.folder('Downloads'));w.project('scratch','Scratch',w.folder('AppData','Local','Unify','scratch'))
 w.chat(1,'pa','codex','Kept');w.chat(2,'loose','codex','Loose chat');w.chat(3,'pa','codex','New thread')
 w.chat(4,'pa','codex','Busy',{status:'running'});w.chat(5,'pa','claudeAgent','Busy',{status:'waiting'})
 w.chat(6,'pa','codex','Child',{lineage:{relationshipToParent:'subagent'}});w.chat(7,'pa','codex','Side',{lineage:{sideChat:true}});w.chat(8,'pa','codex','Step',{lineage:{workflowStep:true}})
 w.chat(9,'pa','codex','Late child');w.db.exec("INSERT INTO orchestration_v2_projection_subagents VALUES('s','thread-1','thread-9')")
 w.chat(10,'pa','codex','Archived',{archived:day(2)});w.chat(11,'pa','codex','Deleted',{deleted:day(2)});w.chat(12,'gone','codex','Orphan')
 w.chat(13,'pa','codex','Not started',{unstarted:true});w.chat(14,'pa','cursor','Other');w.chat(15,'pa','codex','Work account',{instance:'codex_work'})
 w.chat(16,'pa','claudeAgent','Imported',{thread:'import:claudeAgent:'+id(16),provider:false})
 fs.writeFileSync(path.join(w.ctx.base,'userdata','settings.json'),JSON.stringify({providerInstances:{codex_work:{driver:'codex',config:{homePath:'~/.codex-work'}}}}))
 const unify=sync.readUnify(w.ctx)
 assert.deepEqual(unify.projects.map(p=>p.id),['pa']);assert.deepEqual(unify.codex.map(c=>c.native),[1,2,3].map(id));assert.deepEqual(unify.claude.map(c=>c.native),[id(16)])
 assert.deepEqual(unify.skipped,{working:2,otherAssistants:1,otherProfiles:1})
 const {claude}=await w.apply(), touched=changes(w)
 assert.deepEqual(touched.filter(c=>c.method==='thread/name/set').map(c=>c.params.name),['Kept','Loose chat'],'a stand-in title is not copied')
 assert.deepEqual(touched.filter(c=>c.method==='thread/metadata/update').map(c=>c.params.threadId),[id(1),id(3)])
 assert.deepEqual(claude.desktop,[],'an imported chat came from Claude Code already');assert.equal(claude.chats.updated,1)
 fs.writeFileSync(path.join(w.ctx.base,'userdata','settings.json'),JSON.stringify({providerInstances:{codex_work:{driver:'codex',config:{homePath:'~/.codex'}},codex:{driver:'codex',environment:[{name:'CODEX_HOME',value:'C:\\elsewhere'}]}}}))
 assert.deepEqual(sync.readUnify(w.ctx).codex.map(c=>c.native),[id(15)],'profiles are compared by their folder')
})

test('one failing app or chat does not stop the rest, and the next sync carries on',async t=>{
 const w=setup(t);w.project('pa','Alpha',w.folder('work','a'))
 w.chat(1,'pa','codex','One',{native:{locked:true}});w.chat(2,'pa','codex','Two');w.chat(3,'pa','claudeAgent','Three')
 const first=await w.apply();assert.equal(first.codex.chats.failed,1);assert.equal(first.codex.chats.updated,1)
 assert.equal((await sync.run('preview',w.ctx)).preview.codex,1,'a failed chat is offered again')
 w.setState(s=>{s.threads[0].locked=false;s.dieOn='thread/name/set'})
 const second=await w.apply();assert.equal(second.codex.state,'interrupted');assert.equal(second.claude.state,'updated')
 w.setState(s=>{delete s.dieOn;s.noProjects=true})
 const third=await w.apply();assert.equal(third.codex.projects.unsupported,true);assert.equal(w.state().threads[0].name,'One')
 const without=await sync.apply({...w.ctx,codexCommand:[path.join(w.home,'absent.exe')],loadSdk:async()=>{throw Error('absent')}})
 assert.equal(without.result.codex.state,'unavailable');assert.equal(without.result.claude.state,'unavailable')
 w.setState(s=>{s.noProjects=false;s.projects=[];s.deletedKeys=['unify-project-pa']});fs.writeFileSync(w.ctx.ledger,'{broken')
 assert.equal((await w.apply()).codex.projects.removed,1)
})

test('Codex must confirm the expected profile before anything is read or changed',async t=>{
 const w=setup(t);w.project('pa','Alpha',w.folder('work','a'));w.chat(1,'pa','codex','One');w.setState(s=>{s.home='C:\\another\\profile'})
 assert.equal((await w.apply()).codex.state,'unavailable');assert.deepEqual(w.state().calls.map(c=>c.method),['initialize'])
 assert(w.state().env.includes('CODEX_HOME'),'the profile is always named')
})

test('a chat being written keeps its new file time',async t=>{
 const w=setup(t);w.project('pa','Alpha',w.folder('work','a'));w.chat(1,'pa','claudeAgent','Named')
 const plain=w.ctx.loadSdk, old=fs.statSync(w.file(id(1))).mtimeMs
 w.ctx.loadSdk=async()=>{const sdk=await plain();return {...sdk,async renameSession(sid,title){await sdk.renameSession(sid,title);fs.appendFileSync(w.file(sid),'{"type":"user"}\n')}}}
 await w.apply();assert.notEqual(fs.statSync(w.file(id(1))).mtimeMs,old)
})

test('desktop handover and links accept only what Unify lists',async t=>{
 const w=setup(t), odd=w.folder("O'Neil & (co) #1");w.project('pa',"O'Neil",odd)
 w.chat(1,'pa','claudeAgent','One',{cwd:odd});w.chat(2,'pa','codex','Two');w.chat(3,'pa','claudeAgent','Busy',{status:'running'})
 const run=action=>sync.run(action,w.ctx)
 assert.deepEqual(await run('desktop:'+id(1)),{added:true})
 const call=JSON.parse(fs.readFileSync(w.claudeLog,'utf8'))
 assert.deepEqual(call.args,['--desktop','--resume',id(1)]);assert.equal(call.cwd,odd)
 for(const env of [call.env,(await w.apply(),w.state().env)])for(const name of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','CLAUDE_CODE_SESSION_ID','T3CODE_HOME','CLAUDE_CONFIG_DIR'])assert(!env.includes(name),name+' is not passed on')
 assert.deepEqual((await w.apply()).claude.desktop,[],'a chat is offered once')
 fs.writeFileSync(w.claudeLog+'.refuse','')
 await assert.rejects(run('desktop:'+id(1)),{code:'unify:handover'})
 for(const action of ['desktop:'+id(2),'desktop:'+id(3),'desktop:'+id(9),'codex:'+id(1)])await assert.rejects(run(action),{code:'unify:chat'})
 for(const action of ['desktop:--help','delete:'+id(1),'','apply;x',undefined])await assert.rejects(run(action),{code:'unify:action'})
 assert.deepEqual(await run('codex:'+id(2)),{open:'codex://threads/'+id(2)})
 const {open}=await run('project:pa');assert.match(open,/^claude:\/\/code\/new\?folder=[A-Za-z0-9%._~-]+$/);assert.equal(new URL(open).searchParams.get('folder'),odd)
 await assert.rejects(run('project:nope'),{code:'unify:project'})
 const source=fs.readFileSync(path.join(__dirname,'UnifyDesktop.cs'),'utf8');assert(source.includes('claude://code/new\\?folder=[A-Za-z0-9%._~-]'),'the desktop app expects the same link form')
})

test('the script answers with one line of ASCII',t=>{
 const w=setup(t), call=(...args)=>execFileSync(process.execPath,[path.join(__dirname,'UnifySync.cjs'),...args],{env:w.env,encoding:'latin1'})
 w.project('pa','Alpha',w.folder('work','a'))
 const text=call('preview');assert.match(text,/^[\x20-\x7e]+\n$/);assert.equal(JSON.parse(text).preview.projects,1)
 assert.equal(call('nonsense'),'{"error":"action"}\n');assert.equal(call('preview','--smoke'),'{"error":"profile"}\n')
})
