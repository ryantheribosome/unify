'use strict'
// A finished build waits beside the running one as dist-next. Opening Unify puts it in place.
const fs=require('node:fs'),path=require('node:path')
const at=(root,name)=>path.join(root,name)
const complete=dir=>fs.existsSync(path.join(dir,'bin.mjs'))&&fs.existsSync(path.join(dir,'client','index.html'))
// An antivirus scan or a closing server can hold a folder for a moment.
async function move(from,to,tries=20){
 for(;;){
  try{return fs.renameSync(from,to)}catch(err){
   if(--tries<1||!['EPERM','EBUSY','EACCES'].includes(err.code))throw err
   await new Promise(done=>setTimeout(done,250))
  }
 }
}
// A swap that stopped halfway leaves no dist. Put the last working one back.
async function repair(root){
 if(!fs.existsSync(at(root,'dist'))&&fs.existsSync(at(root,'dist-previous')))await move(at(root,'dist-previous'),at(root,'dist'))
}
async function install(root){
 await repair(root)
 if(!complete(at(root,'dist-next')))return false
 fs.rmSync(at(root,'dist-previous'),{recursive:true,force:true,maxRetries:5,retryDelay:200})
 await move(at(root,'dist'),at(root,'dist-previous'))
 try{await move(at(root,'dist-next'),at(root,'dist'))}catch(err){await repair(root);throw err}
 return true
}
// Keeps the build that failed as dist-failed, so it is not tried again.
async function rollback(root){
 fs.rmSync(at(root,'dist-failed'),{recursive:true,force:true,maxRetries:5,retryDelay:200})
 await move(at(root,'dist'),at(root,'dist-failed'))
 await repair(root)
}
module.exports={install,rollback}
