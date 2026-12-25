'use strict'
// Stage the built frontend and backend with their already-installed Windows dependencies.
// Import the same allowlist as the upstream CLI packager. No package scripts or network.
const fs=require('node:fs'),p=require('node:path'),{pathToFileURL}=require('node:url')
const root=p.join(__dirname,'.local','t3code'),server=p.join(root,'apps','server')
const target=p.join(process.env.LOCALAPPDATA,'Unify','app','runtime')
const manifest=dir=>JSON.parse(fs.readFileSync(p.join(dir,'package.json'),'utf8'))
const roots=new Map()
const hostFiles=['UnifyHost.cjs','unify-stop.cjs','unify-update.cjs','codex-path.cjs']
function resolve(dir,name){
  if(!/^(@[a-z\d_.-]+\/)?[a-z\d_.-]+$/i.test(name)||name==='..')throw Error('Invalid package name')
  for(let parent=dir;parent.startsWith(root+p.sep);parent=p.dirname(parent)){
    const source=p.join(parent,'node_modules',name)
    if(fs.existsSync(p.join(source,'package.json')))return fs.realpathSync.native(source)
  }
}
function stage(name,parent,from,optional=false){
  const source=resolve(from,name)
  if(!source){if(optional)return;throw Error("Unresolved runtime dependency: "+name)}
  const cfg=manifest(source)
  if(roots.get(name)===source)return
  const nested=roots.has(name)
  const dest=p.join(nested?parent:target,'node_modules',name)
  if(!nested)roots.set(name,source)
  fs.cpSync(source,dest,{recursive:true,filter:s=>p.basename(s)!=='node_modules'&&!fs.lstatSync(s).isSymbolicLink()})
  for(const sub of Object.keys(cfg.dependencies||{}))stage(sub,dest,source,Boolean(cfg.optionalDependencies?.[sub]))
  for(const sub of Object.keys(cfg.optionalDependencies||{}))stage(sub,dest,source,true)
}
// The Sync button uses the session functions of Anthropic's own SDK. They need this one file and no other package.
function stageSync(){
 const sdk=resolve(server,'@anthropic-ai/claude-agent-sdk')
 if(!sdk)throw Error('Unresolved runtime dependency: @anthropic-ai/claude-agent-sdk')
 fs.mkdirSync(p.join(target,'claude-sdk'),{recursive:true})
 for(const f of ['sdk.mjs','package.json','LICENSE.md'])fs.copyFileSync(p.join(sdk,f),p.join(target,'claude-sdk',f))
 fs.copyFileSync(p.join(__dirname,'UnifySync.cjs'),p.join(target,'UnifySync.cjs'))
}
// Leaves a complete build beside the running one. Unify installs it the next time it opens.
function stageUpdate(){
 const partial=p.join(target,'dist-partial'),next=p.join(target,'dist-next')
 const skipMaps={recursive:true,filter:s=>!s.endsWith('.map')}
 for(const dir of [partial,next])fs.rmSync(dir,{recursive:true,force:true})
 fs.cpSync(p.join(server,'dist'),partial,skipMaps)
 fs.cpSync(p.join(root,'apps/web/dist'),p.join(partial,'client'),skipMaps)
 for(const f of hostFiles)fs.copyFileSync(p.join(__dirname,f),p.join(target,f))
 fs.renameSync(partial,next)
 console.log('Update is waiting. Close and reopen Unify to install it.')
}
async function main(){
 fs.mkdirSync(target,{recursive:true})
 // Adds the Sync button's files and leaves the rest of the installed runtime alone.
 if(process.argv.includes('--sync-only'))return stageSync()
 if(process.argv.includes('--update'))return stageUpdate()
 if(!process.argv.includes('--web-only')){
  stageSync()
  fs.copyFileSync(process.execPath,p.join(target,'node.exe'))
  const {selectCliRuntimeExternalDependencies}=await import(pathToFileURL(p.join(root,'scripts/lib/cli-external-packages.ts')))
  for(const name of Object.keys(selectCliRuntimeExternalDependencies(manifest(server).dependencies)))stage(name,target,server)
  fs.cpSync(p.join(server,'dist'),p.join(target,'dist'),{recursive:true,filter:s=>!s.endsWith('.map')})
  for(const f of hostFiles)fs.copyFileSync(p.join(__dirname,f),p.join(target,f))
  fs.copyFileSync(p.join(root,'LICENSE'),p.join(target,'UPSTREAM-LICENSE.txt'))
  console.log('Staged packages',roots.size)
 }
 if(!process.argv.includes('--server-only')){
  fs.cpSync(p.join(root,'apps/web/dist'),p.join(target,'dist/client'),{recursive:true,filter:s=>!s.endsWith('.map')})
 }
}
main().catch(err=>{console.error(err.message);process.exitCode=1})
