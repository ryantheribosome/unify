'use strict'
const {test,before,after}=require('node:test')
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {enroll,start,limits}=require('./server.cjs'),{fixture,hostile,oddId}=require('./test-fixtures.cjs')
function playwright(){
 for(const name of [process.env.RELAYDESK_PLAYWRIGHT,'playwright',path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')])if(name)try{return require(name)}catch{}
 throw Error('Playwright is not available')
}
const pass=crypto.randomBytes(23).toString('base64url'), shots=process.env.RELAYDESK_SHOTS
let auth,browser
before(async()=>{auth=await enroll(pass);browser=await playwright().chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking']})})
after(()=>browser?.close())

async function desk(t,{width=375,remote=null}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'relaydesk-ui-')), {state,data}=fixture(), clock={skew:0}
 const running=await start({auth,data,remote,dir,at:{local:0,private:0},now:()=>Date.now()+clock.skew})
 const base='http://127.0.0.1:'+running.local.address().port, context=await browser.newContext({viewport:{width,height:812}}), errors=[], seen=[]
 t.after(async()=>{await context.close();for(const s of [running.local,running.private])if(s){s.close();s.closeAllConnections()};fs.rmSync(dir,{recursive:true,force:true});assert.deepEqual(errors,[])})
 await context.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort())
 async function tab(){
 const page=await context.newPage();page.setDefaultTimeout(8000)
 page.on('pageerror',e=>errors.push(e.message))
 page.on('response',r=>seen.push(r.status()+' '+new URL(r.url()).pathname))
 // Page timers are driven by the test, so polls happen when asked.
 await page.clock.install();await page.goto(base+'/',{waitUntil:'load'})
 const click=name=>page.getByRole('button',{name,exact:true}).click()
 return {page,click,
 unlock:async()=>{await page.locator('#password').fill(pass);await click('Unlock');await page.locator('#desk').waitFor()},
 poll:()=>page.clock.runFor(10000),
 gone:async()=>{await page.locator('#gate').waitFor();assert.equal(await page.locator('#view').evaluate(e=>e.childNodes.length),0);assert.equal(await page.locator('#desk').isVisible(),false);assert.equal(await page.evaluate(()=>sessionStorage.length),0)},
 fits:async why=>{assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),why+' is wider than the screen');if(shots)await page.screenshot({path:path.join(shots,width+'-'+why+'.png')})}
 }
 }
 return {dir,state,clock,context,tab,seen}
}
const count=(page,selector,n)=>page.waitForFunction(([s,n])=>document.querySelectorAll(s).length===n,[selector,n])

for(const width of [320,375,1280])test('every view fits and works at '+width+' px',async t=>{
 const d=await desk(t,{width}), {page,click,unlock,gone,fits}=await d.tab()
 await fits('gate');await unlock();await fits('chats')
 await page.getByRole('button',{name:/Build the importer/}).click();await count(page,'article',2);await fits('chat');assert.equal(await page.getByText('Showing the T3 conversation. Newer local activity is kept separate.').count(),1)
 await click('Session info');await page.getByText('50,000 of 200,000 (25%)').waitFor();await count(page,'article',0);await fits('info');await click('Messages');await count(page,'article',2)
 assert.equal(await page.getByRole('link',{name:/Reply in T3/}).count(),1)
 await click('← All chats');await page.getByPlaceholder('Search chat titles').fill('odd');await count(page,'#view .row',1)
 await click('Activity');await page.getByRole('heading',{name:'Other assistants'}).waitFor();await fits('activity')
 await click('Usage');await page.getByRole('heading',{name:'Plan limits'}).waitFor();await fits('usage')
 await click('Access');await page.getByText('This tab').waitFor();await fits('access')
 for(const b of await page.locator('nav button').all())assert((await b.boundingBox()).height>=44)
 await click('Lock');await gone()
})

test('hostile text stays text and odd identifiers open',async t=>{
 const d=await desk(t), {page,unlock,click}=await d.tab();await unlock()
 await page.locator('.row',{hasText:'onerror'}).click();await count(page,'article',1)
 assert.equal(await page.locator('article p').textContent(),hostile)
 assert.equal(await page.locator('#view img,#view script').count(),0);assert.equal(await page.evaluate(()=>window.pwned),undefined)
 await click('← All chats');await page.locator('.row',{hasText:'Odd identifier'}).click();await page.getByText('Found by its exact identifier.').waitFor()
 assert(d.seen.includes('200 /chat/'+encodeURIComponent(oddId)));assert.equal(await page.getByRole('link',{name:/Reply/}).count(),0,'an unexpected link is not offered')
 await click('Activity');await page.getByText('Mystery').waitFor();assert.equal(await page.locator('#view img').count(),0)
})

test('states and attribution are honest',async t=>{
 const d=await desk(t), {page,unlock,click,poll}=await d.tab();await unlock();await click('Activity')
 const side=name=>page.locator('.row',{hasText:name}).locator('.side')
 assert.equal(await side('Importer').textContent(),'Running');assert.match(await side('Importer').getAttribute('class'),/active/)
 assert.equal(await side('Old review').textContent(),'Last seen running');assert.doesNotMatch(await side('Old review').getAttribute('class'),/active/)
 assert.equal(await side('Scout').textContent(),'Quiet');assert.doesNotMatch(await side('Scout').getAttribute('class'),/active/)
 assert.equal(await side('Helper').textContent(),'Running');assert.equal(await side('Mystery').textContent(),'Unknown')
 const under=await page.evaluate(()=>{let h;return Object.fromEntries([...document.querySelectorAll('#view > *')].flatMap(e=>e.tagName==='H2'?(h=e.textContent,[]):e.matches('.row')?[[e.querySelector('strong').textContent,h]]:[]))})
 assert.deepEqual(under,{Codex:'Codex','Claude · T3':'Claude',Scout:'Subagents',Helper:'Other assistants',Mystery:'Other assistants'})
 d.state.fail=true;await poll();await page.getByText(/^Offline/).waitFor();assert.equal(await side('Importer').textContent(),'Last seen running')
 d.state.fail=false;await poll();await page.waitForFunction(()=>!document.querySelector('#fresh').textContent.startsWith('Offline'));assert.equal(await side('Importer').textContent(),'Running')
})

test('session info shows what is known and nothing else',async t=>{
 const d=await desk(t), {page,unlock,click,poll}=await d.tab();await unlock();await page.getByText('Build the importer').click();await click('Session info')
 const side=name=>page.locator('.row',{has:page.locator('strong',{hasText:name})}).first().locator('.side').textContent()
 assert.equal(await side('Model'),'sample-model · high');assert.equal(await side('Total tokens'),'1,234,567');assert.equal(await side('Reader'),'Running')
 await page.locator('.row strong',{hasText:'onerror'}).waitFor();assert.equal(await page.locator('#view img').count(),0)
 d.state.details.get('t1').agents[0].status='completed';await poll();await page.waitForFunction(()=>[...document.querySelectorAll('.row')].find(r=>r.textContent.startsWith('Reader'))?.querySelector('.side').textContent==='Completed')
 await click('← All chats');await page.locator('.row',{hasText:'Odd identifier'}).click();await click('Session info');await page.getByText('None recorded for this chat.').waitFor()
 assert.equal(await page.locator('.row').count(),0,'missing values are left out')
})

test('projects can be told apart and filtered',async t=>{
 const d=await desk(t,{width:320}), {page,unlock,click,poll,fits}=await d.tab();await unlock();assert.equal(await page.locator('.chips').count(),0,'one project needs no filter')
 d.state.snapshot.projects=['Unify','A project with a rather long name for a phone'];d.state.snapshot.chats[0].project=d.state.snapshot.projects[1];await poll();await page.locator('.chips').waitFor();await fits('projects')
 await click(d.state.snapshot.projects[1]);await count(page,'#view .row',1);assert.match(await page.locator('#view .row').textContent(),/Build the importer.*A project with/)
 await click('Activity');await click('Chats');await count(page,'#view .row',1)
 // Removing the selected project on the PC goes back to everything that is left.
 d.state.snapshot.projects=['Unify'];d.state.snapshot.chats.shift();await poll();await count(page,'#view .row',14);assert.equal(await page.locator('.chips').count(),0)
})

test('polls touch only what changed',async t=>{
 const d=await desk(t), {page,unlock,click,poll}=await d.tab();await unlock()
 await page.evaluate(()=>{for(const e of document.querySelectorAll('#view > *'))e.kept=true})
 await page.locator('.row',{hasText:'Sample chat 3'}).focus();d.state.snapshot.chats[0].title='Renamed importer';d.state.snapshot.chats.unshift({...d.state.snapshot.chats[4],id:'new',title:'Brand new'})
 await poll();await page.getByText('Renamed importer').waitFor()
 assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('#view > *')].filter(e=>!e.kept).map(e=>e.querySelector('strong')?.textContent)),['Brand new','Renamed importer'])
 assert.match(await page.evaluate(()=>document.activeElement.textContent),/Sample chat 3/)
 await page.getByPlaceholder('Search chat titles').fill('sample');await poll();assert.equal(await page.getByPlaceholder('Search chat titles').inputValue(),'sample');await count(page,'#view .row',12)
 await page.getByPlaceholder('Search chat titles').fill('');await page.getByText('Renamed importer').click();await count(page,'article',2)
 await page.evaluate(()=>{document.querySelector('article').kept=true});d.state.details.get('t1').messages.push({at:Date.now(),role:'assistant',text:'Done.'})
 await poll();await count(page,'article',3);assert(await page.evaluate(()=>document.querySelector('article').kept))
})

test('an unchanged chat recovers after a failed poll',async t=>{
 const d=await desk(t), {page,unlock,poll}=await d.tab();await unlock();await page.getByText('Build the importer').click();await count(page,'article',2)
 await page.route('**/chat/**',r=>r.abort());await poll();await page.getByText('Could not refresh this chat.',{exact:false}).waitFor();await count(page,'article',2)
 await page.unroute('**/chat/**');await poll();await page.waitForFunction(()=>!document.querySelector('#view').textContent.includes('Could not refresh'));await count(page,'article',2)
 // The first open can fail too.
 await page.getByRole('button',{name:'← All chats'}).click();await page.route('**/chat/**',r=>r.abort());await page.getByText('Build the importer').click();await page.getByText('could not be opened',{exact:false}).waitFor()
 await page.unroute('**/chat/**');await poll();await count(page,'article',2)
 d.state.details.delete('t1');await poll();await page.getByText('no longer available',{exact:false}).waitFor();await count(page,'article',0)
})

test('401 and 403 clear the page from any request',async t=>{
 const d=await desk(t), one=await d.tab()
 for(const status of [401,403])for(const url of ['**/status','**/chat/**']){
 await one.unlock();await one.page.getByText('Build the importer').click();await count(one.page,'article',2)
 await one.page.route(url,r=>r.fulfill({status,contentType:'application/json',body:'{}'}));await one.poll();await one.gone()
 assert.match(await one.page.locator('#notice').textContent(),status===401?/expired/:/refused/);await one.page.unroute(url)
 }
})

test('lock clears while offline and finishes the logout later',async t=>{
 const d=await desk(t), one=await d.tab(), two=await d.tab();await one.unlock();await two.unlock()
 await one.page.route('**/logout',r=>r.abort());await one.click('Lock');await one.gone();await one.page.getByText('could not confirm',{exact:false}).waitFor()
 await two.poll();assert(await two.page.locator('#desk').isVisible(),'the server has not heard yet')
 await one.page.unroute('**/logout');await one.poll();await one.page.getByText('Locked.',{exact:true}).waitFor();await two.poll();await two.gone()
 // Locking when the session is already gone still clears.
 await one.unlock();await one.page.route('**/logout',r=>r.fulfill({status:401,contentType:'application/json',body:'{}'}));await one.click('Lock');await one.gone();await one.page.getByText('Locked.',{exact:true}).waitFor()
})

test('unlocking again before the late logout keeps the new session',async t=>{
 const d=await desk(t), one=await d.tab();await one.unlock();await one.page.route('**/logout',r=>r.abort());await one.click('Lock');await one.gone()
 await one.unlock();await one.page.unroute('**/logout');await one.poll();await one.poll();assert(await one.page.locator('#desk').isVisible())
 await one.click('Access');await one.page.getByText('This tab').waitFor();await count(one.page,'#view .row .side.active',1);assert.equal(await one.page.getByRole('button',{name:'Sign out',exact:true}).count(),0,'the old session was replaced')
})

for(const cancel of [true,false])test('late replies never refill a locked page'+(cancel?'':', even if the request was not cancelled'),async t=>{
 const d=await desk(t), one=await d.tab();if(!cancel)await one.page.evaluate(()=>{AbortSignal.any=()=>new AbortController().signal})
 await one.unlock();const held=[]
 // Real data is fetched while the session is valid, then delivered after the lock.
 for(const url of ['**/status','**/chat/**'])await one.page.route(url,async r=>{const response=await r.fetch();assert.equal(response.status(),200);held.push(()=>r.fulfill({response}).catch(()=>{}))})
 await one.page.getByText('Build the importer').click();await one.poll();for(let i=0;i<60&&held.length<2;i++)await one.page.waitForTimeout(50);assert.equal(held.length,2)
 await one.click('Lock');await one.gone();for(const go of held)await go();await one.page.waitForTimeout(300);await one.gone()
 // A sign-in reply that arrives after the page was left is not kept either.
 let finish;await one.page.route('**/login',async r=>{const response=await r.fetch();await new Promise(x=>finish=x);await r.fulfill({response}).catch(()=>{})})
 await one.page.locator('#password').fill(pass);await one.click('Unlock');while(!finish)await one.page.waitForTimeout(50)
 await one.page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pagehide')));finish();await one.page.waitForTimeout(300);await one.gone()
})

test('expiry locks by itself',async t=>{
 const d=await desk(t), one=await d.tab();await one.unlock()
 d.clock.skew=limits.IDLE-5000;await one.page.evaluate(()=>{active=false});await one.poll()
 await one.page.waitForFunction(()=>deadline-Date.now()<=5000);await one.page.route('**/*',r=>r.abort());await one.page.clock.runFor(5000);await one.gone();assert.match(await one.page.locator('#notice').textContent(),/expired/)
})

test('a device that slept past the limit shows nothing on return',async t=>{
 const d=await desk(t), one=await d.tab();await one.unlock();await one.page.route('**/status',r=>r.abort())
 const hide=on=>one.page.evaluate(on=>{Object.defineProperty(document,'hidden',{value:on,configurable:true});document.dispatchEvent(new Event('visibilitychange'))},on)
 await hide(true);assert.equal(await one.page.locator('#desk').isVisible(),false);await hide(false);assert(await one.page.locator('#desk').isVisible(),'offline return still shows the page')
 await hide(true);await one.page.evaluate(ms=>{const real=Date.now;Date.now=()=>real.call(Date)+ms},limits.IDLE);await hide(false);await one.gone()
})

test('reload keeps this tab, a new tab must unlock, sessions can be signed out',async t=>{
 const d=await desk(t), one=await d.tab();await one.unlock();await one.page.reload();await one.page.locator('#desk').waitFor()
 const two=await d.tab();assert(await two.page.locator('#gate').isVisible());assert.equal(await two.page.locator('#desk').isVisible(),false);await two.unlock();await one.poll();assert(await one.page.locator('#desk').isVisible())
 await one.click('Access');await count(one.page,'#view button.side',1);await one.click('Sign out');await count(one.page,'#view button.side',0);await one.page.getByText('Session signed out').waitFor()
 await two.poll();await two.gone();assert(await one.page.locator('#desk').isVisible())
 await two.unlock();await one.poll();await one.click('Sign out all others');await count(one.page,'#view button.side',0);await two.poll();await two.gone()
})

test('private address appears only once the route is ready',async t=>{
 const d=await desk(t,{remote:{host:'desk.example.ts.net:8443',login:'user@example.test'}}), one=await d.tab();await one.unlock()
 const route=()=>one.page.locator('#route').textContent();assert.equal(await route(),'Local access only')
 fs.writeFileSync(path.join(d.dir,'route.ready'),'');await one.poll();await one.page.getByText('https://desk.example.ts.net:8443').waitFor()
 fs.rmSync(path.join(d.dir,'route.ready'));await one.poll();await one.page.getByText('Local access only').waitFor()
})

test('sign-in errors are clear',async t=>{
 const d=await desk(t), {page,click}=await d.tab()
 for(let i=0;i<limits.ATTEMPTS;i++){await page.locator('#password').fill('incorrect');await click('Unlock');await page.getByText('Incorrect password.').waitFor();assert.equal(await page.locator('#password').inputValue(),'')}
 await page.locator('#password').fill(pass);await click('Unlock');await page.getByText('Too many attempts. Wait 10 min.').waitFor()
})

test('a late chat response cannot populate the previous selection or scroll a different chat',async t=>{
 const d=await desk(t),one=await d.tab(),page=one.page
 await one.unlock()
 let release
 await page.route('**/chat/t1',async r=>{
 const response=await r.fetch();assert.equal(response.status(),200)
 release=()=>r.fulfill({response})
 })
 await page.getByText('Build the importer').click()
 for(let i=0;i<80&&!release;i++)await page.waitForTimeout(50)
 assert(release)
 await page.evaluate(()=>{window.previousSelection=open})
 await one.click('Chats')
 await page.getByText('Odd identifier').click()
 await page.getByText('Found by its exact identifier.').waitFor()
 const received=page.waitForResponse(r=>r.url().endsWith('/chat/t1'))
 await release();await received;await page.waitForTimeout(180)
 assert.equal(await page.evaluate(()=>window.previousSelection.data),undefined)
 assert.equal(await page.getByText('Working on it.').count(),0)
 assert(await page.getByText('Found by its exact identifier.').isVisible())
})
