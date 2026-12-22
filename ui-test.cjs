const {chromium}=require(process.env.USERPROFILE+'/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {create,enroll}=require('./server.cjs'),{once}=require('node:events'),assert=require('node:assert/strict')
async function test(){
 const pass=require('node:crypto').randomBytes(23).toString('base64url')
 const server=create(await enroll(pass),null,require('./data.cjs'))
 server.listen(49321,'127.0.0.1');await once(server,'listening')
 let browser
 try{
 browser=await chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking']})
 for(const width of [375,1280]){
 const page=await browser.newPage({viewport:{width,height:812}})
 await page.route('**/*',r=>r.request().url().startsWith('http://127.0.0.1:49321/')?r.continue():r.abort())
 const errors=[];page.on('response',r=>console.log(r.status(),r.url().split('/')[3]?.slice(0,8)))
 page.on('pageerror',error=>errors.push(error.message))
 page.setDefaultTimeout(8500)
 const click=title=>page.getByRole('button',{name:title,exact:true}).click()
 const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.goto('http://127.0.0.1:49321/',{waitUntil:'domcontentloaded',timeout:16000})
 await page.waitForTimeout(500)
 await fits()
 await page.locator('input[type=password]').fill(pass)
 await click('Unlock')
 await page.locator('#results .row').first().waitFor()
 await fits()
 await page.locator('#results .row').first().click()
 await page.locator('article').first().waitFor()
 assert(await page.getByRole('link',{name:/Reply in T3/}).count()===1)
 await fits()
 await click('Activity');await page.getByRole('heading',{name:'Claude'}).waitFor();await fits()
 await click('Usage');await page.getByRole('heading',{name:'Plan limits'}).waitFor();await fits()
 await click('Lock');await page.locator('#gate').waitFor()
 assert.equal(await page.locator('article').count(),0)
 assert.equal(errors.length,0)
 await page.close()
 console.log(width,'px: unlock, chat, T3 link, activity, usage, lock and width passed')
 }
 }finally{if(browser)await browser.close();server.close()}
}
test().catch(e=>{console.error(e.message.slice(0,110),e.stack.split('\n').filter(l=>l.includes('ui-test.cjs')).slice(-1));process.exitCode=1})
