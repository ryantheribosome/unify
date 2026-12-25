'use strict'
// Brings Codex and Claude Code up to date with the projects and chats in Unify. Unify.exe runs this once per request.
// Both apps already hold the conversations, because Unify runs them through each app. This adds what their lists need.
// Unify's database is opened read-only. Codex is changed only through its app-server, and Claude Code only through its
// own session functions and command line. Nothing is deleted, unarchived or sent to a model.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto')
const {spawn,execFileSync}=require('node:child_process')
const {createInterface}=require('node:readline')
const {pathToFileURL}=require('node:url')
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const SHOWN=50, PAGE=100, WORKING="('preparing','queued','starting','running','waiting')"
const P='orchestration_v2_projection_'
const problem=code=>Object.assign(Error(code),{code:'unify:'+code})
const codeOf=error=>typeof error?.code==='string'&&error.code.startsWith('unify:')?error.code.slice(6):'failed'
const mark=text=>crypto.createHash('sha256').update(text).digest('hex').slice(0,16)
const isFolder=dir=>{try{return fs.statSync(dir).isDirectory()}catch{return false}}
const isFile=file=>{try{return fs.statSync(file).isFile()}catch{return false}}
const inside=(dir,root)=>{const r=path.relative(root,dir);return r===''||!path.isAbsolute(r)&&r.split(path.sep)[0]!=='..'}
// Codex can record a local folder as \\?\C:\..., which names the same place.
const plain=dir=>typeof dir==='string'?dir.replace(/^\\\\\?\\(?=[a-z]:\\)/i,''):''
const samePlace=dir=>path.resolve(plain(dir)).toLowerCase()
const realPlace=dir=>{try{return samePlace(fs.realpathSync.native(plain(dir)))}catch{return samePlace(dir)}}
const readJson=(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))}catch{return fallback}}

function context({env=process.env,home=os.homedir(),smoke=false}={}){
 const root=path.join(env.LOCALAPPDATA||path.join(home,'AppData','Local'),'Unify'), base=smoke?path.join(root,'DesktopSandbox'):root
 // A copy, because the session functions are pointed at a folder through this process's own environment.
 return {env:{...env},home,base,
  codexHome:smoke?path.join(base,'codex'):path.resolve(env.CODEX_HOME?.trim()||path.join(home,'.codex')),
  claudeHome:smoke?path.join(base,'claude'):path.resolve(env.CLAUDE_CONFIG_DIR?.trim()||path.join(home,'.claude')),
  ledger:path.join(base,'sync-state.json')}
}

// What earlier syncs did, so a name or project the user changed in Codex or Claude Code is never put back.
// Titles are kept only as short hashes. `seen` is the Unify title last handled and `set` the last one written.
function loadLedger(file){
 const saved=readJson(file,{}), part=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{}
 return {version:1,
  codex:{projects:part(saved?.codex?.projects),chats:part(saved?.codex?.chats)},
  claude:{chats:part(saved?.claude?.chats),desktop:part(saved?.claude?.desktop),projects:part(saved?.claude?.projects)}}
}
function saveLedger(file,ledger){
 const next=file+'.new'
 fs.writeFileSync(next,JSON.stringify(ledger),{mode:0o600});fs.renameSync(next,file)
}

// The Codex and Claude apps show only their default profile. A Unify provider with its own home belongs elsewhere.
function usesDefaultHome(ctx,settings,driver,instance){
 const [variable,home]=driver==='codex'?['CODEX_HOME',ctx.codexHome]:['CLAUDE_CONFIG_DIR',ctx.claudeHome]
 const entry=settings?.providerInstances?.[instance]
 if(!entry&&instance!==driver)return false
 const set=Array.isArray(entry?.environment)?entry.environment.find(x=>x?.name===variable):undefined
 if(set&&typeof set.value!=='string')return false
 const chosen=[entry?.config?.homePath,set?.value].find(x=>typeof x==='string'&&x.trim())
 return !chosen||samePlace(chosen.trim().replace(/^~(?=$|[\\/])/,()=>ctx.home))===samePlace(home)
}
// A new chat has a stand-in title until its first reply. Both apps already show the first message instead.
function titleOf(value){
 const title=String(value??'').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g,' ').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,200).toWellFormed()
 return /^(?:new thread|untitled thread)$/i.test(title)?'':title
}
function readUnify(ctx){
 const file=path.join(ctx.base,'userdata','statev2.sqlite')
 if(!isFile(file))throw problem('profile')
 const {DatabaseSync}=require('node:sqlite'), db=new DatabaseSync(file,{readOnly:true,allowExtension:false,timeout:4000})
 let projects,rows
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
  const all=sql=>db.prepare(sql).all()
  const open=all('PRAGMA table_info(projection_projects)').some(c=>c.name==='archived_at')?'p.deleted_at IS NULL AND p.archived_at IS NULL':'p.deleted_at IS NULL'
  projects=all('SELECT p.project_id AS id,p.title,p.workspace_root AS root FROM projection_projects p WHERE '+open+' ORDER BY p.created_at')
  // Subagents, side chats and workflow steps are not chats of their own. This matches T3's isListedThreadLineage.
  rows=all(`
   SELECT u.thread_id AS id,u.title,u.project_id AS project,u.updated_at AS stamp,
    COALESCE(json_extract(b.payload_json,'$.driver'),u.default_provider) AS driver,
    json_extract(b.payload_json,'$.providerInstanceId') AS instance,
    json_extract(b.payload_json,'$.nativeThreadRef.nativeId') AS native,
    EXISTS(SELECT 1 FROM ${P}runs r WHERE r.thread_id=u.thread_id AND r.status IN ${WORKING}) AS working
   FROM ${P}threads u JOIN projection_projects p ON p.project_id=u.project_id
   LEFT JOIN ${P}provider_threads b ON b.provider_thread_id=u.active_provider_thread_id
   WHERE ${open} AND u.archived_at IS NULL AND u.deleted_at IS NULL
    AND json_extract(u.payload_json,'$.lineage.relationshipToParent') IS NOT 'subagent'
    AND json_extract(u.payload_json,'$.lineage.sideChat') IS NOT 1
    AND json_extract(u.payload_json,'$.lineage.workflowStep') IS NOT 1
    AND NOT EXISTS(SELECT 1 FROM ${P}subagents s WHERE s.child_thread_id=u.thread_id)
   ORDER BY u.updated_at`)
 }finally{db.close()}
 // Loose files and app-made folders would only clutter the project lists. Unify calls the same places uncategorized.
 const loose=[ctx.base,path.join(ctx.home,'Documents','Codex'),path.join(ctx.home,'Downloads')]
 const listed=[]
 for(const p of projects){
  const root=plain(p.root)
  if(!/^[a-z]:\\/i.test(root.replaceAll('/','\\')))continue
  const dir=path.resolve(root)
  if(dir===path.parse(dir).root||samePlace(dir)===samePlace(ctx.home)||loose.some(x=>inside(dir,x))||!isFolder(dir))continue
  listed.push({id:p.id,name:titleOf(p.title)||path.basename(dir),root:dir})
 }
 const settings=readJson(path.join(ctx.base,'userdata','settings.json'),{}), chats={codex:new Map(),claude:new Map()}
 const skipped={working:0,otherAssistants:0,otherProfiles:0}
 for(const r of rows){
  const driver=r.driver==='claudeAgent'?'claude':r.driver==='codex'?'codex':'', imported=/^import:(.+):([^:]+)$/.exec(r.id)
  if(!driver){skipped.otherAssistants++;continue}
  const native=r.native||imported?.[2]
  // A chat without a first message has nothing in either app yet.
  if(typeof native!=='string'||!uuid.test(native))continue
  if(!usesDefaultHome(ctx,settings,r.driver,r.instance||imported?.[1]||r.driver)){skipped.otherProfiles++;continue}
  // Its owner is still writing to the session.
  if(r.working){skipped.working++;chats[driver].delete(native);continue}
  chats[driver].set(native,{native,title:titleOf(r.title),project:r.project,at:Date.parse(r.stamp)||0,imported:!!imported})
 }
 return {projects:listed,codex:[...chats.codex.values()],claude:[...chats.claude.values()],skipped,settings}
}

function preview(ctx){
 const unify=readUnify(ctx), ledger=loadLedger(ctx.ledger)
 const waiting=(list,done)=>list.filter(c=>done[c.native]?.seen!==mark(c.title)).length
 return {preview:{projects:unify.projects.filter(p=>!ledger.codex.projects[p.id]).length,
  codex:waiting(unify.codex,ledger.codex.chats),claude:waiting(unify.claude,ledger.claude.chats),
  skipped:unify.skipped,total:{projects:unify.projects.length,codex:unify.codex.length,claude:unify.claude.length}}}
}

// Reads and list changes never need a key, so none is passed on. That also rules out any metered account.
function childEnv(env,extra){
 const secret=/^(?:T3CODE_|UNIFY_|VITE_|CLAUDE_CODE_|CLAUDECODE$|ANTHROPIC_|OPENAI_|CODEX_)/i, keep=/^CLAUDE_CODE_GIT_BASH_PATH$/i
 return {...Object.fromEntries(Object.entries(env).filter(([k])=>!secret.test(k)||keep.test(k))),...extra}
}
// Claude Code keeps its sign-in elsewhere once this is set, even to the usual folder, so the usual folder stays unnamed.
const claudeEnv=ctx=>samePlace(ctx.claudeHome)===samePlace(path.join(ctx.home,'.claude'))?{}:{CLAUDE_CONFIG_DIR:ctx.claudeHome}
function findProgram(ctx,name,configured){
 if(typeof configured==='string'&&path.isAbsolute(configured)&&/\.exe$/i.test(configured)&&isFile(configured))return configured
 const key=Object.keys(ctx.env).find(k=>/^path$/i.test(k))
 for(const dir of (ctx.env[key]||'').split(';')){
  const file=path.join(dir.replace(/^"|"$/g,''),name+'.exe')
  if(path.isAbsolute(file)&&isFile(file))return file
 }
}
function findCodex(ctx,settings){
 const found=findProgram(ctx,'codex',settings?.providerInstances?.codex?.config?.binaryPath)
 if(found)return found
 // A Store update moves Codex to a new versioned folder, which leaves the installed PATH entry behind.
 try{
  const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
  const command="Get-AppxPackage -Name OpenAI.Codex | Sort-Object {[version]$_.Version} -Descending | ForEach-Object InstallLocation"
  const dirs=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:15000,stdio:['ignore','pipe','ignore']})
  return dirs.split(/\r?\n/).filter(Boolean).map(dir=>path.join(dir.trim(),'app','resources','codex.exe')).find(isFile)
 }catch{}
}

/** A private app-server over standard input and output. It ends when its input closes. */
async function openCodex(ctx,command){
 const child=spawn(command[0],[...command.slice(1),'app-server'],{cwd:ctx.base,env:childEnv(ctx.env,{CODEX_HOME:ctx.codexHome}),windowsHide:true,stdio:['pipe','pipe','ignore']})
 const waiting=new Map()
 let serial=0,gone=false
 const exited=new Promise(resolve=>{
  const end=()=>{gone=true;for(const w of waiting.values())w.reject(problem('codex'));waiting.clear();resolve()}
  child.once('error',end);child.once('exit',end)
 })
 child.stdin.on('error',()=>{})
 createInterface({input:child.stdout}).on('line',line=>{
  let m;try{m=JSON.parse(line)}catch{return}
  const w=waiting.get(m?.id)
  if(!w||m.method)return
  waiting.delete(m.id)
  if(m.error)w.reject(Object.assign(problem('refused'),{detail:String(m.error.message||'')}))
  else w.resolve(m.result)
 })
 const call=(method,params)=>new Promise((resolve,reject)=>{
  if(gone)return reject(problem('codex'))
  const id=++serial, timer=setTimeout(()=>{waiting.delete(id);reject(problem('codex'))},ctx.patience||30000)
  const settle=done=>value=>{clearTimeout(timer);done(value)}
  waiting.set(id,{resolve:settle(resolve),reject:settle(reject)})
  child.stdin.write(JSON.stringify({id,method,params})+'\n')
 })
 const close=async()=>{
  child.stdin.end()
  const timer=setTimeout(()=>child.kill(),8000)
  await exited;clearTimeout(timer)
 }
 try{
  const started=await call('initialize',{clientInfo:{name:'unify_sync',title:'Unify',version:'1.0.0'},capabilities:{experimentalApi:true}})
  // Nothing is read or changed until Codex confirms which profile it opened.
  if(typeof started?.codexHome!=='string'||realPlace(started.codexHome)!==realPlace(ctx.codexHome))throw problem('codex')
  child.stdin.write('{"method":"initialized"}\n')
 }catch(error){await close();throw error}
 return {call,close,alive:()=>!gone}
}
async function pages(codex,method,params){
 const out=[]
 for(let cursor=null,i=0;i<200;i++){
  const page=await codex.call(method,{...params,limit:PAGE,cursor})
  out.push(...(Array.isArray(page?.data)?page.data:[]))
  if(!page?.nextCursor)break
  cursor=page.nextCursor
 }
 return out
}
/** Decides about one name. A name given in the native app wins unless an earlier sync wrote it. */
function naming(chat,current,before){
 if(!chat.title||current===chat.title)return 'current'
 return !current||mark(current)===before?.set?'rename':'kept'
}
async function syncCodex(ctx,unify,ledger){
 const out={state:'updated',projects:{added:0,present:0,removed:0,failed:0},chats:{updated:0,current:0,kept:0,archived:0,missing:0,failed:0},latest:''}
 const command=ctx.codexCommand||[findCodex(ctx,unify.settings)]
 if(!command[0]||!isFolder(ctx.codexHome))return {...out,state:'unavailable'}
 let codex
 try{codex=await openCodex(ctx,command)}catch{return {...out,state:'unavailable'}}
 try{
  const places=new Map(), done=ledger.codex
  let existing=null
  try{existing=await pages(codex,'project/list',{})}catch(error){if(!codex.alive())throw error;out.projects.unsupported=true}
  if(existing)for(const p of unify.projects){
   const match=existing.find(e=>Array.isArray(e.roots)&&e.roots.some(r=>typeof r?.path==='string'&&samePlace(r.path)===samePlace(p.root)))
   if(match){places.set(p.id,match.id);done.projects[p.id]=match.id;out.projects.present++;continue}
   // It was in Codex after an earlier sync and is gone now, so the user removed it there.
   if(done.projects[p.id]){out.projects.removed++;continue}
   try{
    const {project}=await codex.call('project/create',{name:p.name,roots:[{path:p.root}],idempotencyKey:'unify-project-'+p.id})
    places.set(p.id,project.id);done.projects[p.id]=project.id;existing.push(project);out.projects.added++
   }catch(error){
    if(!codex.alive())throw error
    if(/deleted project/i.test(error.detail||'')){done.projects[p.id]='removed';out.projects.removed++}else out.projects.failed++
   }
  }
  const threads=new Map(), wanted=new Set(unify.codex.map(c=>c.native.toLowerCase()))
  const ids=[...wanted]
  for(let i=0;i<ids.length;i+=PAGE)for(const archived of [false,true]){
   const list=await pages(codex,'thread/list',{includedThreadIds:ids.slice(i,i+PAGE),archived,modelProviders:[],sourceKinds:['cli','vscode','exec','appServer','unknown']})
   for(const thread of list){const id=String(thread?.id).toLowerCase();if(wanted.has(id))threads.set(id,{...thread,archived})}
  }
  // The list uses Codex's index, which can lag behind the saved sessions. A direct read settles what is really missing.
  for(const id of ids.filter(id=>!threads.has(id)))try{
   const {thread}=await codex.call('thread/read',{threadId:id,includeTurns:false})
   if(String(thread?.id).toLowerCase()===id)threads.set(id,{...thread,archived:/[\\/]archived_sessions[\\/]/.test(thread.path||'')})
  }catch(error){if(!codex.alive())throw error}
  for(const chat of unify.codex){
   const thread=threads.get(chat.native.toLowerCase()), before=done.chats[chat.native], after={...before,seen:mark(chat.title)}
   if(!thread){out.chats.missing++;done.chats[chat.native]=after;continue}
   if(thread.archived){out.chats.archived++;done.chats[chat.native]=after;continue}
   try{
    let changed=false
    const name=naming(chat,thread.name,before)
    if(name==='rename'){await codex.call('thread/name/set',{threadId:thread.id,name:chat.title});after.set=mark(chat.title);changed=true}
    const place=places.get(chat.project)
    // A chat that ran in a worktree would otherwise sit outside its project. An assignment is made only once.
    if(place&&!thread.projectId&&before?.project!==place){await codex.call('thread/metadata/update',{threadId:thread.id,projectId:place});after.project=place;changed=true}
    done.chats[chat.native]=after
    out.chats[changed?'updated':name==='kept'?'kept':'current']++
    out.latest=chat.native
   }catch(error){if(!codex.alive())throw error;out.chats.failed++}
  }
 }catch{out.state='interrupted'}finally{await codex.close()}
 return out
}

async function loadSdk(){
 for(const file of [path.join(__dirname,'claude-sdk','sdk.mjs'),path.join(__dirname,'.local','t3code','apps','server','node_modules','@anthropic-ai','claude-agent-sdk','sdk.mjs')])
  if(isFile(file))return import(pathToFileURL(file).href)
 throw problem('sdk')
}
function transcripts(ctx){
 const root=path.join(ctx.claudeHome,'projects'), files=new Map(), folders=new Set()
 if(!isFolder(root))return {files,folders}
 for(const dir of fs.readdirSync(root,{withFileTypes:true})){
  if(!dir.isDirectory())continue
  let entries;try{entries=fs.readdirSync(path.join(root,dir.name),{withFileTypes:true})}catch{continue}
  for(const e of entries)if(e.isFile()&&e.name.endsWith('.jsonl')&&uuid.test(e.name.slice(0,-6))){files.set(e.name.slice(0,-6).toLowerCase(),path.join(root,dir.name,e.name));folders.add(dir.name.toLowerCase())}
 }
 return {files,folders}
}
// Claude Code sorts by file time, so naming an old chat would move it to the top. Its time goes back only when
// the title is the single thing that was added.
async function renameInPlace(sdk,id,title,file){
 const before=fs.statSync(file)
 await sdk.renameSession(id,title)
 try{
  const size=fs.statSync(file).size-before.size
  if(size<=0||size>4096)return
  const added=Buffer.alloc(size), fd=fs.openSync(file,'r')
  try{fs.readSync(fd,added,0,size,before.size)}finally{fs.closeSync(fd)}
  const lines=added.toString('utf8').trim().split('\n')
  if(lines.length===1&&JSON.parse(lines[0]).type==='custom-title')fs.utimesSync(file,before.atime,before.mtime)
 }catch{}
}
async function syncClaude(ctx,unify,ledger){
 const out={state:'updated',chats:{updated:0,current:0,kept:0,archived:0,missing:0,failed:0},desktop:[],desktopMore:0,projects:[],projectsMore:0}
 if(!isFolder(ctx.claudeHome))return {...out,state:'unavailable'}
 // The session functions read this when they are called.
 process.env.CLAUDE_CONFIG_DIR=ctx.claudeHome
 let sdk
 try{sdk=await (ctx.loadSdk||loadSdk)()}catch{return {...out,state:'unavailable'}}
 const {files,folders}=transcripts(ctx), done=ledger.claude, names=new Map(unify.projects.map(p=>[p.id,p.name])), desktop=[]
 for(const chat of unify.claude){
  const before=done.chats[chat.native], after={...before,seen:mark(chat.title)}, file=files.get(chat.native.toLowerCase())
  try{
   const info=file&&await sdk.getSessionInfo(chat.native)
   if(!info){out.chats.missing++;done.chats[chat.native]=after;continue}
   if(info.archived){out.chats.archived++;done.chats[chat.native]=after;continue}
   const name=naming(chat,info.customTitle,before)
   if(name==='rename'){await renameInPlace(sdk,chat.native,chat.title,file);after.set=mark(chat.title)}
   done.chats[chat.native]=after
   out.chats[name==='rename'?'updated':name]++
   // Imported chats came from Claude Code, so only chats that began in Unify are new to its desktop app.
   if(!chat.imported&&!done.desktop[chat.native]&&info.cwd&&isFolder(info.cwd))desktop.push({id:chat.native,title:chat.title||titleOf(info.summary)||'Untitled chat',project:names.get(chat.project)||''})
  }catch{out.chats.failed++}
 }
 desktop.reverse()
 out.desktop=desktop.slice(0,SHOWN);out.desktopMore=desktop.length-out.desktop.length
 // Claude Code has no project list of its own. A folder appears with its first chat.
 const without=unify.projects.filter(p=>!done.projects[p.id]&&!folders.has(p.root.replace(/[^a-zA-Z0-9]/g,'-').toLowerCase()))
 out.projects=without.slice(0,SHOWN).map(p=>({id:p.id,name:p.name}));out.projectsMore=without.length-out.projects.length
 return out
}
async function apply(ctx){
 const unify=readUnify(ctx), ledger=loadLedger(ctx.ledger)
 const result={skipped:unify.skipped}
 // One app being unavailable must not hold back the other, and finished work is recorded either way.
 result.codex=await syncCodex(ctx,unify,ledger);saveLedger(ctx.ledger,ledger)
 result.claude=await syncClaude(ctx,unify,ledger);saveLedger(ctx.ledger,ledger)
 return {result}
}

/** Claude Code's own handover to its desktop app, for one chat that Unify lists. */
async function toDesktop(ctx,id){
 const unify=readUnify(ctx)
 if(!unify.claude.some(c=>c.native===id))throw problem('chat')
 process.env.CLAUDE_CONFIG_DIR=ctx.claudeHome
 const sdk=await (ctx.loadSdk||loadSdk)(), info=await sdk.getSessionInfo(id)
 if(!info?.cwd||!isFolder(info.cwd))throw problem('chat')
 const command=ctx.claudeCommand||[findProgram(ctx,'claude',unify.settings?.providerInstances?.claudeAgent?.config?.binaryPath)]
 if(!command[0])throw problem('claude')
 const child=spawn(command[0],[...command.slice(1),'--desktop','--resume',id],{cwd:info.cwd,env:childEnv(ctx.env,claudeEnv(ctx)),windowsHide:true,stdio:'ignore'})
 const code=await new Promise(resolve=>{
  const timer=setTimeout(()=>{child.kill();resolve(-1)},ctx.patience||45000)
  const end=value=>{clearTimeout(timer);resolve(value)}
  child.once('error',()=>end(-1));child.once('exit',end)
 })
 if(code!==0)throw problem('handover')
 const ledger=loadLedger(ctx.ledger);ledger.claude.desktop[id]=Date.now();saveLedger(ctx.ledger,ledger)
 return {added:true}
}
// Unify.exe opens these links and accepts no other form.
function openProject(ctx,id){
 const project=readUnify(ctx).projects.find(p=>p.id===id)
 if(!project)throw problem('project')
 const ledger=loadLedger(ctx.ledger);ledger.claude.projects[id]=Date.now();saveLedger(ctx.ledger,ledger)
 return {open:'claude://code/new?folder='+encodeURIComponent(project.root).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())}
}
function openChat(ctx,id){
 if(!readUnify(ctx).codex.some(c=>c.native===id))throw problem('chat')
 return {open:'codex://threads/'+id.toLowerCase()}
}
async function run(action,ctx){
 if(action==='preview')return preview(ctx)
 if(action==='apply')return apply(ctx)
 const [,kind,id]=/^(desktop|project|codex):([\w:.-]{1,160})$/.exec(action||'')||[]
 if(kind==='project')return openProject(ctx,id)
 if(kind&&uuid.test(id))return kind==='desktop'?toDesktop(ctx,id):openChat(ctx,id)
 throw problem('action')
}
async function main(){
 const args=process.argv.slice(2)
 let reply
 try{reply=await run(args[0],context({smoke:args.includes('--smoke')}))}catch(error){reply={error:codeOf(error)}}
 // Plain ASCII, so the console code page cannot change a title.
 const text=JSON.stringify(reply).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))
 process.stdout.write(text+'\n',()=>process.exit(0))
}
if(require.main===module)main()
module.exports={context,readUnify,preview,apply,run,loadLedger,childEnv,titleOf}
