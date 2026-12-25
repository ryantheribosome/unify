'use strict'
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {install,rollback}=require('./unify-update.cjs')
const build=(root,name,label)=>{
 fs.mkdirSync(path.join(root,name,'client'),{recursive:true})
 fs.writeFileSync(path.join(root,name,'bin.mjs'),label)
 fs.writeFileSync(path.join(root,name,'client','index.html'),label)
}
const read=(root,name)=>fs.readFileSync(path.join(root,name,'bin.mjs'),'utf8')
const setup=t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'unify-update-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));build(root,'dist','old');return root}
test('installs a waiting build once and can go back',async t=>{
 const root=setup(t);build(root,'dist-previous','older');build(root,'dist-next','new')
 assert.equal(await install(root),true)
 assert.equal(read(root,'dist'),'new');assert.equal(read(root,'dist-previous'),'old')
 assert.equal(await install(root),false)
 await rollback(root)
 assert.equal(read(root,'dist'),'old');assert.equal(read(root,'dist-failed'),'new')
 assert.equal(await install(root),false)
})
test('ignores an incomplete build and repairs an interrupted swap',async t=>{
 const root=setup(t);build(root,'dist-next','new');fs.rmSync(path.join(root,'dist-next','client'),{recursive:true})
 assert.equal(await install(root),false);assert.equal(read(root,'dist'),'old')
 fs.renameSync(path.join(root,'dist'),path.join(root,'dist-previous'))
 assert.equal(await install(root),false);assert.equal(read(root,'dist'),'old')
})
