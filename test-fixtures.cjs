'use strict'
// Invented data only. Nothing here reads a real workspace, account or session.
const hostile='<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>'
const oddId='t:odd/id%2F?#ü'
function fixture(at=Date.now()){
 const chat=(id,title,more={})=>({id,title,at:at-60000,source:'T3',project:'Unify',link:'https://app.t3.codes/threads/env-1/'+encodeURIComponent('thread-1'),status:'completed',...more})
 const state={
 calls:0,delay:null,fail:false,
 snapshot:{at,projects:['Unify'],warnings:[],
 chats:[chat('t1','Build the importer'),chat(oddId,'Odd identifier',{link:'javascript:alert(1)'}),chat('t3',hostile+' \u202Etxt.exe'),
 ...Array.from({length:12},(_,i)=>chat('c'+i,'Sample chat '+i,{source:'Codex',link:''}))],
 agents:[
 {name:'Codex',group:'Codex',detail:'Importer',status:'running',at:at-1000,tools:['shell']},
 {name:'Claude · T3',group:'Claude',detail:'Old review',status:'running',at:at-3600000,tools:[]},
 {name:'Scout',group:'Subagents',detail:'Codex subagent',status:'inactive',at:at-2000,tools:[]},
 {name:'Helper',group:'Other',detail:'Another assistant',status:'in_progress',at:at-1000,tools:[]},
 {name:'Mystery',group:'Unlisted',detail:hostile,status:'',at:0,tools:['a','b','c','d','e'],rollout_path:'PRIVATE-FIELD'}],
 limits:[{name:'Codex',minutes:300,used:42,reset:at+3600000,at},{name:'Claude',minutes:10080,used:88,reset:at-1000,at}],
 usage:[{name:'codex',tokens:1234567,from:'2026-01-01',to:'2026-01-31',at}]},
 details:new Map([
 ['t1',{messages:[{at:at-9000,role:'user',text:'Please build it.',internal:'PRIVATE-FIELD'},{at:at-8000,role:'assistant',text:'Working on it.'}],partial:false,localNewer:true,
 info:{project:'Unify',model:'sample-model',effort:'high',used:50000,max:200000,tokens:1234567,started:at-600000,path:'PRIVATE-FIELD'},
 agents:[{name:'Reader',detail:'Explore · sample-model',status:'running',at:at-1000,prompt:'PRIVATE-FIELD'},{name:hostile,detail:'',status:'completed',at:at-5000}]}],
 [oddId,{messages:[{at,role:'assistant',text:'Found by its exact identifier.'}],partial:false,localNewer:true}],
 ['t3',{messages:[{at,role:'user',text:hostile},{at,role:'system',text:'PRIVATE-FIELD'}],partial:false,localNewer:false}]])
 }
 const data={
 async collect(){state.calls++;if(state.delay)await state.delay;if(state.fail)throw Error('synthetic failure PRIVATE-FIELD');return {snapshot:state.snapshot}},
 async messages(id){if(state.fail)throw Error('synthetic failure');return state.details.get(id)??null}
 }
 return {state,data}
}
module.exports={fixture,hostile,oddId}
