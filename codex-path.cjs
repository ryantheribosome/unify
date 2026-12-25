'use strict'
// Store updates move Codex to a new versioned folder and delete the old one.
// Repoint any PATH entry from paths.txt whose pinned version no longer exists.
const fs=require('node:fs'), path=require('node:path')
const {execFileSync}=require('node:child_process')
const pinned=[
 {match:/\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\resources\\?$/i,name:'OpenAI.Codex',sub:'app\\resources',exe:'codex.exe'},
 {match:/\\WindowsApps\\OpenAI\.CodexPrimaryRuntime\.[^\\]+\\dependencies\\native\\git\\cmd\\?$/i,name:'OpenAI.CodexPrimaryRuntime.*',sub:'dependencies\\native\\git\\cmd',exe:'git.exe'},
]
function installed(name){
 const command=`Get-AppxPackage -Name '${name}' | Sort-Object {[version]$_.Version} -Descending | ForEach-Object InstallLocation`
 const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32\\WindowsPowerShell\\v1.0\\powershell.exe')
 return execFileSync(shell,['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','ignore']}).split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
}
function refresh(value){
 return value.split(';').map(entry=>{
  const rule=pinned.find(r=>r.match.test(entry))
  if(!rule||fs.existsSync(path.join(entry,rule.exe)))return entry
  try{
   return installed(rule.name).map(dir=>path.join(dir,rule.sub)).find(dir=>fs.existsSync(path.join(dir,rule.exe)))||entry
  }catch{return entry} // never block Unify from starting
 }).join(';')
}
module.exports={refresh}
