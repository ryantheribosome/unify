'use strict'
// window.renderAgentMap(host, agents, onChat)
// Draws Me, then leads, then their subagents, inside `host`. Call it again on every poll with the
// same host: elements, focus, pan and zoom are kept, and only what changed is written.
;(()=>{
const WIDE=152, TALL=44, GAP=20, DROP=52, TRUNK=16   // map units
const PAD=28, FOOT=72, MIN=.1, MAX=2, READABLE=.55    // screen units and zoom limits
const SVG='http://www.w3.org/2000/svg'
const maps=new WeakMap()

const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el}
const clamp=(n,low,high)=>Math.max(low,Math.min(high,n))
const words=value=>value===null||value===undefined?'':String(value).trim()
const write=(el,text)=>{if(el.textContent!==text)el.textContent=text}
const mark=(el,name,value)=>{if(value===null)el.removeAttribute(name);else if(el.getAttribute(name)!==String(value))el.setAttribute(name,value)}
const plural=(n,word)=>n+' '+word+(n===1?'':'s')
// "Last seen running" is history, so only a leading word counts as live.
const tone=status=>/^(running|working|active|busy|starting)\b/i.test(status)?'live':/^(waiting|blocked|needs|error|failed|stuck)\b/i.test(status)?'wait':'idle'
function when(at){
 const date=at===null||at===undefined||at===''?null:new Date(at)
 return date&&!isNaN(date)?date.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):''
}

// Unknown parents and loops attach to Me, so every agent is always reachable.
function build(agents,order){
 const root={id:null,name:'Me',kids:[],up:null}, nodes=new Map()
 for(const a of Array.isArray(agents)?agents:[]){
 if(!a||a.id===null||a.id===undefined||nodes.has(String(a.id)))continue
 const id=String(a.id)
 nodes.set(id,{id,from:a.parentId===null||a.parentId===undefined?null:String(a.parentId),name:words(a.name)||'Unnamed agent',task:words(a.task),
 status:words(a.status),project:words(a.project),group:words(a.group),at:a.at,chat:typeof a.chatId==='string'&&a.chatId?a.chatId:null,kids:[],up:null})
 }
 // Siblings stay in first-seen order, so a feed sorted by time does not shuffle the map.
 for(const id of order.keys())if(!nodes.has(id))order.delete(id)
 let next=Math.max(-1,...order.values())+1
 for(const id of nodes.keys())if(!order.has(id))order.set(id,next++)
 for(const n of nodes.values()){
 let up=nodes.get(n.from)||root
 for(let p=up;p;p=p.up)if(p===n){up=root;break}
 n.up=up
 }
 for(const n of [...nodes.values()].sort((a,b)=>order.get(a.id)-order.get(b.id)))n.up.kids.push(n)
 return root
}

// Large families wrap into rows. The parent's line runs down the middle, so rows never cross it.
function rows(kids){
 const full=kids.reduce((sum,k)=>sum+k.l+k.r+GAP,0)
 if(full<=6*(WIDE+GAP))return [kids]
 const limit=Math.max(4*(WIDE+GAP),Math.sqrt(5*kids.reduce((sum,k)=>sum+(k.l+k.r+GAP)*(k.h+DROP),0)))
 const out=[[]]
 let used=0
 for(const k of kids){
 const w=k.l+k.r+GAP
 if(used&&used+w>limit+1){out.push([]);used=0}
 out[out.length-1].push(k);used+=w
 }
 return out
}
function measure(n){
 n.l=n.r=WIDE/2;n.h=TALL
 if(!n.kids.length)return
 n.kids.forEach(measure)
 let y=TALL+DROP
 const all=rows(n.kids)
 all.forEach((row,i)=>{
 if(i===all.length-1){
 let x=0
 for(const k of row){k.dx=x+k.l;x+=k.l+k.r+GAP}
 const middle=(row[0].dx+row[row.length-1].dx)/2
 for(const k of row)k.dx-=middle
 }else{
 const total=row.reduce((sum,k)=>sum+k.l+k.r,0), left=[], right=[]
 let used=0
 for(const k of row){const w=k.l+k.r;(!left.length||used+w/2<=total/2?left:right).push(k);used+=w}
 let x=-TRUNK
 for(const k of left.reverse()){k.dx=x-k.r;x-=k.l+k.r+GAP}
 x=TRUNK
 for(const k of right){k.dx=x+k.l;x+=k.l+k.r+GAP}
 }
 for(const k of row){k.dy=y;n.l=Math.max(n.l,k.l-k.dx);n.r=Math.max(n.r,k.r+k.dx)}
 y+=Math.max(...row.map(k=>k.h))+DROP
 })
 n.h=y-DROP
}
function place(n,x,y,depth,list){
 n.x=x;n.y=y;n.depth=depth;list.push(n)
 for(const k of n.kids)place(k,x+k.dx,y+k.dy,depth+1,list)
 return list
}
function line(n){
 const p=n.up, start='M'+p.x+' '+(p.y+TALL), bus=n.y-DROP/2, across=n.x-p.x
 if(Math.abs(across)<1)return start+'V'+n.y
 const bend=Math.min(10,Math.abs(across)/2), side=Math.sign(across)*bend
 return start+'V'+(bus-bend)+'Q'+p.x+' '+bus+' '+(p.x+side)+' '+bus+'H'+(n.x-side)+'Q'+n.x+' '+bus+' '+n.x+' '+(bus+bend)+'V'+n.y
}

let serial=0
function create(host){
 const el=make('div','agent-map'), view=make('div','am-view'), grid=make('div','am-grid'), world=make('div','am-world'), tree=make('div','am-tree')
 const help=make('p','am-help','Arrow keys move between agents. Enter opens a chat when there is one.'), empty=make('p','am-empty','No agents yet')
 const svg=document.createElementNS(SVG,'svg'), lines=document.createElementNS(SVG,'path'), trail=document.createElementNS(SVG,'path')
 const card=make('div','am-card'), title=make('strong'), task=make('p'), facts=make('div','am-facts'), tools=make('div','am-tools')
 help.id='agent-map-help-'+(++serial)
 svg.setAttribute('aria-hidden','true');svg.setAttribute('class','am-lines');trail.setAttribute('class','am-trail');svg.append(lines,trail)
 grid.setAttribute('aria-hidden','true');card.setAttribute('aria-hidden','true');card.hidden=true;empty.hidden=true
 tree.setAttribute('role','tree');tree.setAttribute('aria-label','Agent map');tree.setAttribute('aria-describedby',help.id)
 tools.setAttribute('role','group');tools.setAttribute('aria-label','Map view')
 title.dir=task.dir='auto'
 card.append(title,task,facts);world.append(svg,tree);view.append(grid,world);el.append(view,empty,card,tools,help)

 const map={el,order:new Map(),parts:new Map(),list:[],root:null,onChat:null}
 let x=0,y=0,k=1,width=0,height=0
 let moved=false                       // the person chose this view, so refreshes leave it alone
 let hover,focus,current=null          // undefined is nothing, null is Me
 let start=null,dragging=false,mute=0,pressed=0,kind='mouse'
 const fingers=new Map()
 const find=id=>id===undefined?undefined:map.list.find(n=>n.id===id)
 const hot=()=>find(hover)||find(focus)

 function apply(glide=false){
 const r=map.root
 if(!r||!width)return
 x=clamp(x,60-r.r*k,width-60+r.l*k);y=clamp(y,40-r.h*k,height-40)
 el.classList.toggle('am-glide',glide)
 world.style.transform='translate('+x+'px,'+y+'px) scale('+k+')'
 let step=24*k
 while(step<15)step*=2
 grid.style.backgroundSize=step+'px '+step+'px';grid.style.backgroundPosition=x+'px '+y+'px'
 pin()
 }
 function fitted(){const r=map.root;return clamp(Math.min((width-2*PAD)/(r.l+r.r),(height-PAD-FOOT)/r.h),MIN,1)}
 function fit(glide){
 const r=map.root
 k=fitted();x=width/2-(r.r-r.l)/2*k;y=PAD+Math.max(0,(height-PAD-FOOT-r.h*k)/2);apply(glide)
 }
 function recenter(glide){x=width/2;y=PAD;apply(glide)}
 // Fit everything at first, unless that would make the names too small to read.
 function settle(){if(fitted()>=READABLE)fit();else{k=.75;recenter()}}
 function zoom(to,px,py,glide){to=clamp(to,MIN,MAX);x=px-(px-x)*to/k;y=py-(py-y)*to/k;k=to;moved=true;apply(glide)}
 function reveal(n){
 const half=WIDE/2*k+12, sx=x+n.x*k, top=y+n.y*k, wasX=x, wasY=y
 if(sx-half<0)x+=half-sx;else if(sx+half>width)x-=sx+half-width
 if(top<12)y+=12-top;else if(top+TALL*k>height-FOOT)y-=top+TALL*k-height+FOOT
 if(x!==wasX||y!==wasY){moved=true;apply()}
 }

 function pin(){
 const n=hot()
 if(!n){card.hidden=true;return}
 const sx=x+n.x*k, top=y+n.y*k, bottom=top+TALL*k
 if(bottom<0||top>height||sx+WIDE/2*k<0||sx-WIDE/2*k>width){card.hidden=true;return}
 card.hidden=false
 const w=card.offsetWidth, h=card.offsetHeight
 card.style.left=clamp(sx-w/2,8,Math.max(8,width-w-8))+'px'
 card.style.top=(top-h-10>=8?top-h-10:clamp(bottom+10,8,Math.max(8,height-h-8)))+'px'
 }
 function show(){
 const n=hot()
 let path=''
 for(let p=n;p&&p.up;p=p.up)path+=line(p)
 mark(trail,'d',path)
 for(const part of map.parts.values())part.el.classList.toggle('am-hot',!!n&&part.id===n.id)
 if(n){
 write(title,n.name);write(task,n.up?n.task||'No task reported':summary())
 const list=n.up?[[n.status,'am-'+tone(n.status)],[n.project],[n.group],[when(n.at)],[n.chat&&'Open chat','am-open']].filter(f=>f[0]):[]
 facts.replaceChildren(...list.map(([text,cls])=>make('span',cls,text)));facts.hidden=!list.length
 }
 pin()
 }
 function summary(){
 const total=map.list.length-1, leads=map.root.kids.length, live=map.list.filter(n=>n.up&&tone(n.status)==='live').length
 return total?plural(leads,'lead')+' and '+plural(total-leads,'subagent')+', '+live+' running':'No agents yet'
 }
 function enter(id){current=id;for(const part of map.parts.values())mark(part.el,'tabindex',part.id===current?0:-1)}
 function choose(n){if(n&&n.chat&&typeof map.onChat==='function')map.onChat(n.chat)}
 const under=target=>{const hit=target.closest?.('.am-node');return hit?[...map.parts.values()].find(p=>p.el===hit)?.id:undefined}
 const local=e=>{const box=view.getBoundingClientRect();return {x:e.clientX-box.left,y:e.clientY-box.top}}

 view.addEventListener('pointerdown',e=>{
 if(e.pointerType==='mouse'&&e.button!==0)return
 if(e.isPrimary){fingers.clear();dragging=false;mute=0;pressed=e.timeStamp;kind=e.pointerType}
 if(fingers.size>1)return
 fingers.set(e.pointerId,local(e));start=local(e)
 if(fingers.size===2)drag()
 if(kind!=='mouse'){hover=fingers.size===1?under(e.target):undefined;show()}
 })
 function drag(){
 dragging=moved=true;el.classList.add('am-dragging')
 for(const id of fingers.keys())try{view.setPointerCapture(id)}catch{}
 }
 view.addEventListener('pointermove',e=>{
 const was=fingers.get(e.pointerId)
 if(!was)return
 if(e.pointerType==='mouse'&&!(e.buttons&1)){release(e);return}
 const now=local(e)
 if(!dragging){if(Math.hypot(now.x-start.x,now.y-start.y)<(kind==='mouse'?4:9))return;hover=undefined;drag();show()}
 if(fingers.size===1){x+=now.x-was.x;y+=now.y-was.y;fingers.set(e.pointerId,now);apply();return}
 const other=[...fingers].find(([id])=>id!==e.pointerId)[1]
 const before=Math.hypot(was.x-other.x,was.y-other.y)||1, after=Math.hypot(now.x-other.x,now.y-other.y)||1
 x+=(now.x-was.x)/2;y+=(now.y-was.y)/2;fingers.set(e.pointerId,now)
 zoom(k*after/before,(now.x+other.x)/2,(now.y+other.y)/2)
 })
 function release(e){
 if(!fingers.delete(e.pointerId)||fingers.size)return
 // A drag, or a long touch that only peeks at the details, must not open a chat.
 if(dragging||kind!=='mouse'&&e.timeStamp-pressed>450)mute=performance.now()+350
 dragging=false;el.classList.remove('am-dragging')
 }
 view.addEventListener('pointerup',release);view.addEventListener('pointercancel',release)
 view.addEventListener('contextmenu',e=>{if(kind!=='mouse'&&fingers.size)e.preventDefault()})
 // Plain scrolling belongs to the page. Ctrl and the wheel, or a trackpad pinch, zooms.
 view.addEventListener('wheel',e=>{
 if(!e.ctrlKey&&!e.metaKey)return
 e.preventDefault()
 const at=local(e);zoom(k*Math.exp(-clamp(e.deltaY*(e.deltaMode?16:1),-50,50)*.008),at.x,at.y)
 },{passive:false})
 view.addEventListener('scroll',()=>{view.scrollLeft=view.scrollTop=0})

 tree.addEventListener('pointerover',e=>{if(e.pointerType!=='mouse'||dragging)return;const id=under(e.target);if(id!==hover){hover=id;show()}})
 tree.addEventListener('pointerout',e=>{if(e.pointerType==='mouse'&&hover!==undefined&&under(e.relatedTarget||view)!==hover){hover=undefined;show()}})
 tree.addEventListener('click',e=>{if(performance.now()>=mute)choose(find(under(e.target)))})
 tree.addEventListener('focusin',e=>{
 const id=under(e.target)
 if(id===undefined)return
 enter(id)
 if(e.target.matches(':focus-visible')){focus=id;hover=undefined;reveal(find(id));show()}
 })
 tree.addEventListener('focusout',e=>{
 if(map.drawing)return
 focus=undefined
 if(kind!=='mouse'&&!tree.contains(e.relatedTarget))hover=undefined
 show()
 })
 tree.addEventListener('keydown',e=>{
 if(e.ctrlKey||e.altKey||e.metaKey||e.shiftKey)return
 const n=find(under(e.target))
 if(!n)return
 const level=map.list.filter(o=>o.depth===n.depth), i=level.indexOf(n)
 let to
 switch(e.key){
 case 'ArrowUp':to=n.up;break
 case 'ArrowDown':to=n.kids[0];break
 case 'ArrowLeft':to=level[i-1];break
 case 'ArrowRight':to=level[i+1];break
 case 'Home':to=map.root;break
 case 'Enter':case ' ':e.preventDefault();if(!e.repeat)choose(n);return
 case 'Escape':if(!card.hidden){hover=focus=undefined;show()}return
 default:return
 }
 e.preventDefault()
 if(to)map.parts.get(to.id).el.focus({preventScroll:true})
 })

 for(const [text,label,run] of [
 ['−','Zoom out',()=>zoom(k/1.3,width/2,height/2,true)],
 ['+','Zoom in',()=>zoom(k*1.3,width/2,height/2,true)],
 ['Fit','Fit all agents',()=>{moved=true;fit(true)}],
 ['Recenter','Recenter on Me',()=>{moved=true;recenter(true)}]
 ]){
 const b=make('button','',text)
 b.type='button';b.title=label;b.setAttribute('aria-label',label);b.addEventListener('click',()=>{if(width)run()});tools.append(b)
 }

 function resize(){
 const w=view.clientWidth, h=view.clientHeight
 if(!w||!h||w===width&&h===height)return
 const wide=w-width, first=!width
 width=w;height=h
 if(!map.root)return
 if(first||!moved)settle();else{x+=wide/2;apply()}
 }
 new ResizeObserver(resize).observe(view)

 map.draw=agents=>{
 const held=hot(), size=map.root&&[map.root.l,map.root.r,map.root.h].join()
 const root=build(agents,map.order)
 measure(root);map.root=root;map.list=place(root,0,0,0,[])
 const live=new Set(map.list.map(n=>n.id)), active=[...map.parts.values()].find(p=>p.el===document.activeElement)
 map.drawing=true
 for(const [id,part] of map.parts)if(!live.has(id)){part.el.remove();map.parts.delete(id)}
 let next=tree.firstChild
 for(const n of map.list){
 let part=map.parts.get(n.id)
 if(!part){
 part={id:n.id,el:make('div'),name:make('span','am-name')}
 part.name.dir='auto';part.el.setAttribute('role','treeitem');part.el.append(make('i'),part.name);map.parts.set(n.id,part)
 }
 const cls='am-node '+(n.up?(n.depth===1?'am-lead ':'')+'am-'+tone(n.status):'am-me')+(n.chat?' am-chat':'')
 if(part.cls!==cls)part.el.className=part.cls=cls
 write(part.name,n.name)
 mark(part.el,'aria-label',(n.up?[n.name,n.task.slice(0,300)||'No task reported',n.status,n.project,n.chat?'Opens chat':'']:['Me',summary()]).filter(Boolean).join(', '))
 mark(part.el,'aria-level',n.depth+1);mark(part.el,'aria-setsize',n.up?n.up.kids.length:1);mark(part.el,'aria-posinset',n.up?n.up.kids.indexOf(n)+1:1)
 const at='translate('+(n.x-WIDE/2)+'px,'+n.y+'px)'
 if(part.at!==at)part.el.style.transform=part.at=at
 if(part.el===next)next=next.nextSibling;else tree.insertBefore(part.el,next)
 }
 map.drawing=false
 mark(lines,'d',map.list.filter(n=>n.up).map(line).join(''))
 empty.hidden=map.list.length>1
 if(!live.has(hover))hover=undefined
 if(!live.has(focus))focus=undefined
 enter(live.has(current)?current:null)
 resize()
 const same=held&&find(held.id)
 if(width&&!moved&&size!==[root.l,root.r,root.h].join())settle()
 // Whatever is being pointed at or focused stays under the pointer when the layout shifts.
 else if(same&&moved&&(same.x!==held.x||same.y!==held.y)){x-=(same.x-held.x)*k;y-=(same.y-held.y)*k;apply()}
 // Moving or removing the focused element drops focus, so put it back.
 if(active&&document.activeElement!==active.el)map.parts.get(live.has(active.id)?active.id:null).el.focus({preventScroll:true})
 show()
 }
 return map
}

window.renderAgentMap=(host,agents,onChat)=>{
 let map=maps.get(host)
 if(!map)maps.set(host,map=create(host))
 map.onChat=onChat
 if(map.el.parentNode!==host)host.append(map.el)
 map.draw(agents)
}
})()
