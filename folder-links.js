'use strict'
// Finds local Windows folder candidates in chat text. Returns [{start,end,path,label}], ordered and
// non-overlapping, where text.slice(start,end) is the source to replace with a link showing `label`.
// Markdown links and code spans are covered whole; quotes and prose punctuation stay outside the range.
// Matching is syntactic only: the native host must still confirm that `path` is a local directory.
function folderLinks(text){
 if(typeof text!=='string')return []
 const MAX=1024,found=[]
 const add=(start,end,path,label)=>found.push({start,end,path,label})

 // Returns a usable drive path, or null. `decode` is for Markdown destinations, which are URL encoded.
 function local(raw,decode=false){
  let path=raw.trim()
  const uri=/^file:\/\/\/(?=[a-z]:[\\/])/i.test(path)
  if(uri){path=path.slice(8);if(/[?#]/.test(path))return null}
  if(uri||decode){
   if(/%(?:2f|5c)/i.test(path))return null
   try{path=decodeURIComponent(path)}catch{if(uri)return null}
  }
  if(path.length>MAX||!/^[a-z]:(?:\\+|\/)(?![\\/])/i.test(path))return null
  // Reserved characters, controls, and invisible or direction-changing characters that disguise a path.
  if(/[<>:"|?*\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(path.slice(2)))return null
  const device=/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])\s*(?:\..*)?$/i
  // Windows drops trailing dots and spaces, so such names (and "..") would point somewhere else.
  if(path.slice(3).split(/[\\/]+/).some(name=>/^ |[. ]$/.test(name)||device.test(name)))return null
  return path.replace(/\\{2,}/g,'\\')
 }

 function trimProse(value,before){
  const pairs={')':'(',']':'[','}':'{'}
  if(before==='_'&&value.endsWith('_'))value=value.slice(0,-1)
  for(;;){
   const last=value.at(-1),open=pairs[last]
   if(/[.,;!?'’”»…。，、！？；]/.test(last)||open&&value.split(last).length>value.split(open).length)value=value.slice(0,-1)
   else return value
  }
 }

 // A path between matching quotes or angle brackets may contain spaces.
 function quoted(part,at){
  const close={'"':'"',"'":"'",'“':'”','‘':'’','«':'»','<':'>'}[part[at-1]]
  if(!close)return null
  const line=part.slice(at,at+MAX).split(/[\r\n]/,1)[0]
  let end=line.indexOf(close)
  while(end>0&&/['’]/.test(close)&&/[\p{L}\p{N}]/u.test(line[end+1]||''))end=line.indexOf(close,end+1)
  if(end<1)return null
  const value=line.slice(0,end)
  return /[\\/]\.\.$/.test(value)?null:trimProse(value).trimEnd()
 }

 // An unquoted path ends at whitespace, unless the following words clearly continue a folder name.
 function bare(part,at){
  const token=/(?:(?![;,][a-z]:[\\/])[^\s<>:"|?*`“”])*/iy
  const more=/(?: [\p{Lu}\p{N}(](?:[^\s<>:"|?*`“”\\/]*[^\s<>:"|?*`“”\\/.,;!?])?){1,3}\\/uy
  const head=/^(?:file:\/\/\/)?[a-z]:/i.exec(part.slice(at,at+10))[0]
  let end=at+head.length
  const read=pattern=>{pattern.lastIndex=end;const hit=pattern.exec(part);if(!hit)return false;end+=hit[0].length;return true}
  read(token)
  if(/^[a-z]:[\\/]+Program$/i.test(part.slice(at,end))&&read(/ Files(?: \(x86\))?(?![\p{L}\p{N}])/iuy))read(token)
  while(end-at<MAX&&head.length===2&&/\\[^\\/]*[^\\/.,;!?'’]$/.test(part.slice(at,end))&&read(more))read(token)
  const value=part.slice(at,end),next=part.slice(end,end+2)
  // file.js:12, streams, URI queries, C:\Users\<name> and parent references are not folder names.
  if(value.length>MAX||/^:[\w$\\/]/.test(next)||head.length>2&&/^\?\S/.test(next)||/[\\/]$/.test(value)&&next[0]==='<'||/[\\/]\.\.$/.test(value))return null
  return trimProse(value,part[at-1])
 }

 function scanPlain(from,to){
  const part=text.slice(from,to)
  const pattern=/((?:file:\/\/\/)?[a-z]:[\\/])|[a-z][a-z0-9+.-]{1,30}:\/\/[^\s<>"`]*|\b(?:javascript|vbscript|data|blob|mailto|about):[^\s<>"`]*/gi
  for(let hit;(hit=pattern.exec(part));){
   if(!hit[1])continue
   const at=hit.index
   // Joined to a preceding word, host, scheme, slash or device prefix: not a local absolute path.
   if(!/[\p{L}\p{N}:/\\%@]/u.test(part[at-1]||' ')){
    const match=[quoted,bare].map(read=>read(part,at)).find(value=>value&&local(value))
    if(match){
     const path=local(match),end=at+match.length
     add(from+at,from+end,path,/^file:/i.test(match)?path:match)
     pattern.lastIndex=end
     continue
    }
   }
   const skip=/[^\s<>"`]*/y
   skip.lastIndex=at;skip.exec(part)
   pattern.lastIndex=Math.max(skip.lastIndex,at+hit[0].length)
  }
 }

 // Reads [label](destination "title") on one line, allowing spaces and balanced parentheses.
 function markdown(at){
  const line=text.slice(at,at+2*MAX).split(/[\r\n]/,1)[0]
  let depth=0,close=0
  for(;close<line.length;close++){
   const char=line[close],escaped=line[close-1]==='\\'
   if(char==='['&&!escaped)depth++
   else if(char===']'&&(!escaped||depth===1&&line[close+1]==='(')&&--depth===0)break
  }
  if(depth||line[close+1]!=='(')return null
  let end=close+2,quote=false,angle=/^\s*</.test(line.slice(end))
  for(depth=1;end<line.length;end++){
   const char=line[end]
   if(angle){if(char==='>')angle=false}
   else if(char==='"')quote=!quote
   else if(!quote&&char==='(')depth++
   else if(!quote&&char===')'&&--depth===0)break
  }
  if(end>=line.length)return null
  let target=line.slice(close+2,end).trim().replace(/\s+(?:"[^"]*"|'[^']*')$/,'')
  target=/^<(.*)>$/.exec(target)?.[1]??target
  if(/^[a-z]:\//i.test(target))target=target.replace(/\\([()[\]_])/g,'$1')
  const label=line.slice(1,close).replace(/\\([[\]])/g,'$1').trim().replace(/^(`+)(.+)\1$/,'$2').trim()
  return {end:at+end+1,path:local(target,true),label}
 }

 // Returns the inside and end of a code span or fenced block. An unfinished fence runs to the end.
 function code(at,ticks){
  const inner=at+ticks.length,rest=text.slice(inner)
  const lineStart=/(?:^|[\r\n])[ \t]*$/.test(text.slice(Math.max(0,at-MAX),at))
  if(ticks.length>2&&lineStart&&!/^[^\r\n]*`/.test(rest)){
   const shut=new RegExp('[\\r\\n][ \\t]*`{'+ticks.length+',}[ \\t]*(?=[\\r\\n]|$)').exec(rest)
   return shut?{inner,close:inner+shut.index,end:inner+shut.index+shut[0].length}:{inner,close:text.length,end:text.length}
  }
  for(const run of rest.matchAll(/`+|\r?\n[ \t]*\r?\n/g)){
   if(run[0][0]!=='`')return null
   if(run[0].length===ticks.length)return {inner,close:inner+run.index,end:inner+run.index+ticks.length}
  }
  return null
 }

 const marker=/`+|\[/g
 let done=0
 for(let hit;(hit=marker.exec(text));){
  let start=hit.index
  if(hit[0]==='['){
   const link=text[start-1]==='\\'?null:markdown(start)
   if(!link)continue
   const image=text[start-1]==='!'
   scanPlain(done,start)
   // Images and links to anywhere else are skipped whole, so their labels never become folder links.
   if(link.path&&!image)add(start,link.end,link.path,link.label||link.path)
   done=link.end
  }else{
   const span=code(start,hit[0])
   if(!span)continue
   scanPlain(done,start)
   const value=text.slice(span.inner,span.close).trim(),path=local(value)
   if(path)add(start,span.end,path,/^file:/i.test(value)?path:value)
   else scanPlain(span.inner,span.close)
   done=span.end
  }
  marker.lastIndex=done
 }
 scanPlain(done,text.length)
 return found
}
if(typeof module!=='undefined'&&module.exports)module.exports={folderLinks}
