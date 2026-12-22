'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {DatabaseSync}=require('node:sqlite')
const {randomUUID}=require('node:crypto')
const {clean}=require('./data.cjs')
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
 const scan=()=>readJobs(jobs,project,clean,stats)
 const first=scan()
 assert.equal(first.length,1);assert.equal(first[0].count,1);assert.equal(first[0].limits.length,0)
 scan();assert.equal(stats.bytes,0)
 fs.appendFileSync(log,action);assert.equal(scan()[0].count,2);assert.equal(stats.bytes,Buffer.byteLength(action))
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
}
test().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
 if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('relaydesk-test-'))fs.rmSync(tmp,{recursive:true,force:true})
})
