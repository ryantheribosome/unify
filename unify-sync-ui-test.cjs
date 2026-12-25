'use strict'
// Runs the window caption and Sync dialog on an invented page. A stand-in replaces Unify.exe, so no app is opened.
const {test,before,after}=require('node:test')
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
function playwright(){
 for(const name of [process.env.RELAYDESK_PLAYWRIGHT,'playwright',path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')])if(name)try{return require(name)}catch{}
 throw Error('Playwright is not available')
}
const shots=process.env.RELAYDESK_SHOTS, hostile='<img src=x onerror="window.pwned=1">'
let browser
before(async()=>{browser=await playwright().chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking']})})
after(()=>browser?.close())
const none={working:0,otherAssistants:0,otherProfiles:0}, chats={updated:0,current:0,kept:0,archived:0,missing:0,failed:0}
const preview=(more={})=>({preview:{projects:2,codex:1,claude:3,skipped:none,total:{projects:4,codex:9,claude:9},...more}})
const result=({codex={},claude={},skipped=none}={})=>({result:{skipped,
 codex:{state:'updated',projects:{added:2,present:2,removed:0,failed:0},chats:{...chats,updated:1},latest:'01990000-0000-7000-8000-000000000001',...codex},
 claude:{state:'updated',chats:{...chats,updated:3},desktop:[],desktopMore:0,projects:[],projectsMore:0,...claude}}})
const item=(n,title)=>({id:'01990000-0000-7000-8000-00000000001'+n,title,project:'Alpha'})

async function open(t,replies,{width=1200,dark=true}={}){
 const context=await browser.newContext({viewport:{width,height:760}}), errors=[], sent=[], held=[]
 t.after(async()=>{await context.close();assert.deepEqual(errors,[])})
 await context.route('**/*',r=>r.request().url()==='http://127.0.0.1/'?r.fulfill({contentType:'text/html',body:`<!doctype html><title>Sample</title><style>:root{${dark?'--background:#17191d;--foreground:#f4f4f5;--popover:#202329;--popover-foreground:#f4f4f5;--border:#3f434b;--muted-foreground:#a1a1aa':'--background:#fdfdfd;--foreground:#18181b;--popover:#fff;--popover-foreground:#18181b;--border:#e4e4e7;--muted-foreground:#71717a'}}body{margin:0;font:14px Segoe UI;background:var(--background)}</style><div data-unify-toolbar style="height:32px"><button>Panels</button></div><div id="root"></div>`}):r.abort())
 const page=await context.newPage();page.setDefaultTimeout(6000)
 page.on('pageerror',e=>errors.push(e.message))
 await page.exposeFunction('hostMessage',async message=>{
  sent.push(message)
  const [,id,action]=/^unify:sync:(\d+):(.+)$/.exec(message)||[];if(!id)return
  let reply=replies[action]??replies[action.split(':')[0]];if(typeof reply==='function')reply=await reply(sent.length)
  if(reply==='hold')return held.push(value=>page.evaluate(m=>window.fromHost(m),'unify:sync:'+id+':'+JSON.stringify(value)))
  await page.evaluate(m=>window.fromHost(m),'unify:sync:'+id+':'+JSON.stringify(reply))
 })
 await page.addInitScript(()=>{const heard=[];window.chrome={webview:{postMessage:m=>window.hostMessage(m),addEventListener:(_,f)=>heard.push(f)}};window.fromHost=data=>heard.forEach(f=>f({data}))})
 await page.addInitScript({content:['folder-links.js','UnifyCaption.js','UnifySyncDialog.js'].map(f=>fs.readFileSync(path.join(__dirname,f),'utf8')).join('\n;\n')})
 await page.goto('http://127.0.0.1/')
 const dialog=page.getByRole('dialog'), click=name=>dialog.getByRole('button',{name,exact:true}).click()
 return {page,sent,held,dialog,click,start:()=>page.getByRole('button',{name:'Sync with Codex and Claude Code'}).or(page.locator('[data-unify-sync]')).first().click(),
  asked:()=>sent.map(m=>m.split(':').slice(3).join(':')),shot:async name=>{if(shots)await page.screenshot({path:path.join(shots,'sync-'+name+'.png')})}}
}

test('the caption holds Sync beside the window controls',async t=>{
 const d=await open(t,{preview:preview()},{width:900})
 const names=await d.page.locator('#unify-caption button').evaluateAll(all=>all.map(b=>b.getAttribute('aria-label')||b.textContent))
 assert.deepEqual(names,['Sync','Minimize window','Maximize window','Close window'])
 const [bar,tools]=await d.page.evaluate(()=>[document.querySelector('#unify-caption').getBoundingClientRect().left,document.querySelector('[data-unify-toolbar] button').getBoundingClientRect().right])
 assert(bar>tools);assert(bar>=900-14*16,'the toolbar leaves enough room')
 await d.page.locator('[data-window=maximize]').click();await d.page.locator('[data-window=close]').click()
 assert.deepEqual(d.sent,['unify:maximize','unify:close'])
})

test('nothing changes until the user agrees',async t=>{
 const d=await open(t,{preview:preview({skipped:{working:1,otherAssistants:2,otherProfiles:0}}),apply:result()})
 await d.start();await d.dialog.getByText('New or renamed since the last sync: 2 projects, 1 Codex chat and 3 Claude chats.').waitFor()
 await d.dialog.getByText('1 chat is still working. Sync again when it finishes.').waitFor();await d.shot('ready')
 assert.deepEqual(d.asked(),['preview'])
 await d.click('Cancel');assert.equal(await d.dialog.count(),0);assert.deepEqual(d.asked(),['preview'])
 await d.start();await d.click('Sync now');await d.dialog.getByText('Added 2 projects and updated 1 chat.').waitFor()
 assert.deepEqual(d.asked(),['preview','preview','apply'])
 await d.dialog.getByText('Sync finished.').waitFor()
})

test('new chats go to the Claude desktop app one at a time and can be retried',async t=>{
 let refused=true
 const d=await open(t,{preview:preview(),apply:result({claude:{desktop:[item(1,hostile),item(2,'Second chat')],projects:[{id:'p-1',name:'Beta'},...Array.from({length:30},(_,i)=>({id:'q-'+i,name:'Sample '+i}))]}}),
  ['desktop:'+item(2).id]:()=>refused?{error:'handover'}:{added:true},desktop:{added:true},project:{opened:true},codex:{opened:true}})
 await d.start();await d.click('Sync now');await d.dialog.getByText('Second chat',{exact:true}).waitFor();await d.shot('done')
 const done=await d.dialog.getByRole('button',{name:'Done'}).boundingBox();assert(done.y+done.height<760,'Done stays in view')
 assert.equal(await d.dialog.getByText(hostile,{exact:true}).count(),1);assert.equal(await d.page.evaluate(()=>window.pwned),undefined)
 await d.click('Add '+hostile);await d.dialog.getByText('Sent to Claude').waitFor()
 await d.click('Add Second chat');await d.dialog.getByText(/It may still be open in Unify/).waitFor()
 refused=false;await d.click('Add all 2');await d.page.waitForFunction(()=>document.querySelector('#unify-sync').shadowRoot.querySelectorAll('li[data-done]').length===2)
 assert.deepEqual(d.asked().slice(2),['desktop:'+item(1).id,'desktop:'+item(2).id,'desktop:'+item(2).id],'a chat already sent is not sent again')
 await d.click('Open Beta');await d.click('Open latest chat in Codex')
 await d.page.waitForTimeout(100);assert.deepEqual(d.asked().slice(-2),['project:p-1','codex:01990000-0000-7000-8000-000000000001'])
})

test('a hidden sync carries on and its result is kept',async t=>{
 const d=await open(t,{preview:preview(),apply:'hold'})
 await d.start();await d.click('Sync now');await d.click('Hide')
 const button=d.page.locator('[data-unify-sync]')
 assert.equal(await button.textContent(),'Syncing');assert.equal(await button.getAttribute('aria-busy'),'true')
 await d.start();await d.dialog.getByText('Updating Codex and Claude Code.').waitFor();await d.click('Hide')
 await d.held[0](result());await d.page.waitForFunction(()=>document.querySelector('[data-unify-sync]').textContent==='Synced')
 await d.start();await d.dialog.getByText('Sync finished.').waitFor();assert.deepEqual(d.asked(),['preview','apply'])
 await d.click('Done');await d.start();await d.dialog.getByRole('button',{name:'Sync now'}).waitFor()
})

test('problems are explained in plain words, without dot separators',async t=>{
 const texts=[], read=async d=>texts.push(await d.dialog.innerText())
 for(const [replies,expected] of [
  [{preview:{error:'profile'}},'Unify has no saved projects or chats yet.'],
  [{preview:{error:'surprise'}},'Something went wrong. Nothing was removed. Try again.'],
  [{preview:preview({projects:0,codex:0,claude:0})},'Nothing new since the last sync.']]){
  const d=await open(t,replies,{dark:false});await d.start();await d.dialog.getByText(expected).waitFor();await read(d);await d.shot('light-'+texts.length)
 }
 const d=await open(t,{preview:preview(),apply:result({skipped:{working:2,otherAssistants:1,otherProfiles:1},
  codex:{state:'interrupted',projects:{added:0,present:0,removed:1,failed:1,unsupported:true},chats:{...chats,kept:1,archived:2,missing:1,failed:1}},claude:{state:'unavailable'}})},{width:900})
 await d.start();await d.click('Sync now');await d.dialog.getByText('Sync finished with some items left.').waitFor()
 for(const text of ['Codex stopped before the update finished. Sync again to carry on.','2 items could not be updated. Sync again later.','1 chat has no saved history in the app and can only be read in Unify.'])await d.dialog.getByText(text).waitFor()
 await read(d);await d.shot('problems')
 for(const text of texts)assert.doesNotMatch(text,/[·•∙⋅|]/)
 const done=await d.dialog.getByRole('button',{name:'Done'}).boundingBox();assert(done.y+done.height<760)
 const box=await d.dialog.boundingBox();assert(box.x>=0&&box.x+box.width<=900&&box.y>=0&&box.y+box.height<=760)
})
