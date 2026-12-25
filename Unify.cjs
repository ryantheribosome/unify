'use strict'
// The dedicated browser profile and all conversation data live outside the checkout.
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const {fork} = require('node:child_process')
const {once} = require('node:events')
const readline = require('node:readline')
const {setTimeout: delay} = require('node:timers/promises')
const root = path.join(__dirname,'.local','t3code')
const {chromium} = require(require.resolve('playwright',{paths:[path.join(root,'apps','web'),path.join(root,'node_modules','.pnpm','node_modules')]}))
const base = path.join(process.env.LOCALAPPDATA,'Unify')
const testing = process.argv.includes('--verify')
const host = '127.0.0.1'
const status = path.join(base,'launcher-status.txt')
const note = text => {fs.writeFileSync(status,text); console.log(text)}
async function launch(){
 fs.mkdirSync(base,{recursive:true})
 if(!fs.existsSync(path.join(base,'userdata','statev2.sqlite'))) throw Error('profile')
 const socket=net.createServer()
 socket.listen(testing?0:49427,host)
 await once(socket,'listening')
 const port=socket.address().port
 await new Promise(resolve=>socket.close(resolve))
 const origin='http://'+host+':'+port
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(T3CODE_|UNIFY_|VITE_)/i.test(key)))
 Object.assign(env,{UNIFY_LOCAL_DESKTOP:'1',T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD:'false',T3CODE_TAILSCALE_SERVE:'false',T3CODE_TELEMETRY_ENABLED:'false'})
 const server=fork(path.join(root,'apps/server/dist/bin.mjs'),['--mode','web','--host',host,'--port',String(port),'--base-dir',base,'--no-browser'],{cwd:base,env,windowsHide:true,silent:true,execArgv:['--import',require('node:url').pathToFileURL(path.join(__dirname,'unify-stop.cjs')).href]})
 server.stderr.resume()
 let context
 const done=once(server,'exit')
 try{
  note('Starting Unify')
  // Pair through the local pipe. Never put the admin URL in a process argument or log.
  const pairing=new Promise((resolve,reject)=>{
   const lines=readline.createInterface({input:server.stdout})
   lines.on('line',line=>{
    const match=line.match(/pairingUrl:\s*(http:\/\/[^\s]+)/)
    if(match&&new URL(match[1]).origin===origin) resolve(match[1])
   })
   lines.on('close',()=>reject(Error('server')))
  })
  const url=await Promise.race([pairing,delay(90000,null,{ref:false}).then(()=>{throw Error('timeout')})])
  context=await chromium.launchPersistentContext(testing?'':path.join(base,'EdgeProfile'),{
    channel:'msedge',headless:testing,chromiumSandbox:true,viewport:testing?{width:1512,height:930}:null,
    args:['--disable-background-networking','--no-first-run',...(testing?[]:['--app=about:blank','--window-size=1440,960'])]})
  const page=context.pages()[0]||await context.newPage()
  if(testing) page.on('pageerror',ex=>console.log('page error',ex.name))
  const closed=page.waitForEvent('close',{timeout:0}).catch(()=>{})
  await page.goto(url,{waitUntil:'domcontentloaded'})
  if(testing){
    await page.getByText('All projects',{exact:true}).first().waitFor({timeout:15000}).catch(()=>{})
    console.log(await page.evaluate(()=>({ui:[...document.querySelectorAll('button')].map(n=>n.getAttribute('aria-label')||n.innerText).filter(x=>/^(Continue|Skip|Next|Start|Open sidebar|Go back|New thread|Toggle sidebar|Create|Get started|Import|Connect|Add project|Search|Settings|All projects|Sign in|Done|Finish)$/i.test(x)),dialogs:document.querySelectorAll('[role=dialog]').length,sidebar:document.querySelectorAll('[data-sidebar]').length,title:document.title.includes('Unify'),projects:document.body.innerText.includes('All projects'),pair:document.body.innerText.includes('Pairing'),buttons:document.querySelectorAll('button').length,heading:[...document.querySelectorAll('h1,h2')].map(n=>n.innerText).filter(s=>/^(Welcome|Connect|Sign in|Choose|Set up|Get started|Something went wrong)/i.test(s)).map(s=>s.split(' ')[0])})))
    await page.getByText('All projects',{exact:true}).first().click({timeout:3000})
    const dialog=page.getByRole('dialog')
    await dialog.locator('li').first().waitFor({timeout:5000})
    console.log('visible project cards',await dialog.locator('li:has(h3)').count())
    console.log('thread links',await dialog.locator('li li button').count())
    const target=await dialog.locator('li li button span[dir]').last().textContent()
    await dialog.getByRole('searchbox').first().fill(target,{timeout:4000})
    await delay(500)
    console.log('filtered project cards',await dialog.locator('li:has(h3)').count())
    const row=dialog.locator('li li button').first()
    if(!await row.count())throw Error('search');{
     await row.click({timeout:3000})
     await dialog.waitFor({state:'hidden',timeout:4000})
     await delay(3500)
     console.log('opened chat',await page.evaluate(()=>({editor:!!document.querySelector('[contenteditable=true],textarea'),setup:/<environment_context>|<subagent_notification>|<in-app-browser-context>|<send_user_message_question_reply>/.test(document.body.innerText)})))
    }
  } else {
    note('Unify is running')
    await Promise.race([closed,done])
  }
 }finally{
  await context?.close().catch(()=>{})
  if(server.connected)server.send('shutdown')
  await Promise.race([done,delay(12000,null,{ref:false})])
  if(server.exitCode===null)server.kill()
 }
}
launch().catch(e=>{note(e.code==='EADDRINUSE'?'Unify is already open or its port is in use.':'Unify could not start. Check the build and the local profile.');if(testing)console.log(e.name,e.stack?.match(/unify\.cjs:\d+/ig));process.exitCode=1})

