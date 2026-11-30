const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),code=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const node={style:{},classList:{toggle(){},add(){},remove(){}}};const box={WamamaFinance:require('../financial-rules.js'),console,Intl,Date,URL,Map,Set,Promise,AbortController,window:{addEventListener(){}},document:{addEventListener(){},getElementById(){return node},querySelector(){return null},documentElement:node},navigator:{onLine:true},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},setInterval(){},setTimeout(){return 1},clearTimeout(){},requestAnimationFrame(){},supabase:{createClient(){return {auth:{onAuthStateChange(){}}}}}};
vm.createContext(box);vm.runInContext(code.slice(0,code.indexOf('(async function boot(){')),box);const run=s=>vm.runInContext(s,box);

(async()=>{
run(`state.staff={id:'admin',role:'admin',business_id:'biz'};state._accountEpoch=1;
globalThis.messages=[];toast=m=>messages.push(m);memberActivityReady=()=>true;pageMemberActivityReview=()=>{};ensureFreshToken=async()=>true;
globalThis.dialog=null;modal=opts=>{dialog=opts};closeModal=()=>{};globalThis.calls=[];globalThis.downloads=[];globalThis.unique=0;globalThis.crypto={randomUUID:()=> 'request-reference-'+(++unique)};
globalThis.fields={'bulk-delete-export-check':{checked:true},'bulk-delete-confirm':{value:'DELETE 2'}};document.getElementById=id=>fields[id]||{textContent:''};
downloadBulkMemberDeletionData=(data,suffix)=>downloads.push({data,suffix});
globalThis.rows=Array.from({length:64},(_,i)=>({id:'m'+i,name:'Client '+i,groupId:i<60?'g1':'g2',officerId:'officer',member:{status:'active'},financiallyClear:true}));buildMemberActivityRows=()=>rows;
state._memberActivityFilters={group:'g1'};selectAllMemberActivityMatches();`);
assert.equal(run('state._memberActivitySelection.size'),60,'select all spans every matching page and excludes other filters');
run('clearMemberActivitySelection()');assert.equal(run('state._memberActivitySelection.size'),0);
run(`rows=[{id:'a',name:'Client <A>',member:{exited_at:'2026-11-20'},financiallyClear:true},
{id:'b',name:'Blocked on server',member:{exited_at:'2026-11-20'},financiallyClear:true},
{id:'c',name:'Client C',member:{exited_at:'2026-11-20'},financiallyClear:true},
{id:'d',name:'Still active',member:{status:'active'},financiallyClear:true}];
state._memberActivitySelection=new Set(['a','b','c','d']);state.data.members=rows.map(r=>({id:r.id}));
globalThis.makeReview=id=>({eligible:true,member_id:id,client_name:rows.find(r=>r.id===id)?.name,snapshot_hash:'hash-'+id,export_data:{'public.pb_members':[{id}]}});
sb.rpc=async(name,args)=>{calls.push({name,args});return {data:args.p_delete?{deleted:true}:args.p_member_id==='b'?{eligible:false,blockers:['Deposit balance changed']}:makeReview(args.p_member_id),error:null}};
globalThis.refreshed=[];refreshAfterMemberDeletions=async reviews=>{refreshed.push(reviews);state._accountEpoch++;return true};`);
await run('openBulkMemberDeletion()');
assert.equal(run('calls.length'),3,'only formal exits with locally clear balances are sent for fresh review');
assert.match(run('dialog.body'),/4 selected · 2 eligible for deletion · 2 skipped/);assert.match(run('dialog.body'),/Client &lt;A&gt;/);
run('globalThis.confirmAction=dialog.actions[2].onClick');
await run('confirmAction()');assert.equal(run('calls.filter(c=>c.args.p_delete).length'),0,'export is required');
run('dialog.actions[1].onClick()');assert.equal(run('downloads[0].data.clients.length'),2);assert.equal(run('downloads[0].data.skipped.length'),2);
run("fields['bulk-delete-confirm'].value='DELETE 4'");await run('confirmAction()');assert.equal(run('calls.filter(c=>c.args.p_delete).length'),0,'confirmation must match exact eligible count');
run("fields['bulk-delete-confirm'].value='DELETE 2'");await run('confirmAction()');
assert.deepEqual(Array.from(run('calls.filter(c=>c.args.p_delete)'),c=>c.args.p_member_id),['a','c']);
assert.equal(run('calls.at(-1).args.p_expected_hash'),'hash-c');assert.equal(run('calls.at(-1).args.p_export_confirmed'),true);
assert.match(run('dialog.body'),/2 deletions confirmed/);assert.equal(run('refreshed[0].length'),2);
await run('confirmAction()');assert.equal(run('calls.filter(c=>c.args.p_delete).length'),2,'double click cannot repeat the batch');
// Partial failure stops before the next client. Results identify all unattempted clients.
run(`state._accountEpoch=10;calls=[];downloads=[];rows=['a','c','e'].map(id=>({id,name:'Client '+id,member:{exited_at:'2026-11-20'},financiallyClear:true}));state._memberActivitySelection=new Set(['a','c','e']);
fields['bulk-delete-confirm'].value='DELETE 3';sb.rpc=async(name,args)=>{calls.push({name,args});return args.p_delete&&args.p_member_id==='c'?{error:{message:'Records changed since preview'}}:{data:args.p_delete?{deleted:true}:makeReview(args.p_member_id),error:null}};`);
await run('openBulkMemberDeletion()');run('dialog.actions[1].onClick()');await run('dialog.actions[2].onClick()');
assert.deepEqual(Array.from(run('calls.filter(c=>c.args.p_delete)'),c=>c.args.p_member_id),['a','c']);
assert.match(run('dialog.body'),/1 deletions confirmed/);assert.match(run('dialog.body'),/Not attempted/);
run('dialog.actions[0].onClick()');assert.equal(run("downloads.at(-1).data.results[2].status"),'Not attempted — processing stopped');
// No formal exits: no backend request or deletion is attempted.
run(`state._accountEpoch=20;calls=[];rows=[{id:'active',name:'Active saver',member:{status:'active'},financiallyClear:true}];state._memberActivitySelection=new Set(['active']);`);
await run('openBulkMemberDeletion()');assert.equal(run('calls.length'),0);assert.match(run('dialog.title'),/No selected clients can be deleted/);
// Cancelling a preview stops subsequent checks and never performs deletion.
run(`state._accountEpoch=30;rows=[{id:'a',name:'Client A',member:{exited_at:'2026-11-20'},financiallyClear:true}];state._memberActivitySelection=new Set(['a']);calls=[];globalThis.releasePreview=null;
sb.rpc=(name,args)=>{calls.push({name,args});return new Promise(resolve=>releasePreview=resolve)};`);
const waiting=run('openBulkMemberDeletion()');await new Promise(resolve=>setImmediate(resolve));
run('dialog.actions[0].onClick();releasePreview({data:makeReview("a"),error:null})');await waiting;
assert.equal(run('calls.length'),1);assert.equal(run('calls[0].args.p_delete'),false);
run("state.staff.role='loan_officer';calls=[]");await run('openBulkMemberDeletion()');assert.equal(run('calls.length'),0,'officer cannot bulk delete');
console.log('PASS: select-all across filtered pages, clear selection, formal-exit prerequisites, fresh server checks, excluded balances, full export, exact-count confirmation, request binding, no double submit, stop-on-error and explicit unattempted results.');
})().catch(e=>{console.error(e);process.exit(1)});
