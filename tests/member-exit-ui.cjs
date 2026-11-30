const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),code=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const node={style:{},classList:{toggle(){},add(){},remove(){}}};const box={WamamaFinance:require('../financial-rules.js'),console,Intl,Date,URL,Map,Set,Promise,AbortController,window:{addEventListener(){}},document:{addEventListener(){},getElementById(){return node},querySelector(){return null},documentElement:node},navigator:{onLine:true},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},setInterval(){},setTimeout(){return 1},clearTimeout(){},requestAnimationFrame(){},supabase:{createClient(){return {auth:{onAuthStateChange(){}}}}}};
vm.createContext(box);vm.runInContext(code.slice(0,code.indexOf('(async function boot(){')),box);const run=s=>vm.runInContext(s,box);

(async()=>{
run(`state.staff={id:'admin',business_id:'biz',role:'admin'};state.data.members=[{id:'client',full_name:'Client',status:'active'}];state._accountEpoch=10;
ensureFreshToken=async()=>true;toast=()=>{};globalThis.dialog=null;modal=opts=>{dialog=opts};closeModal=()=>{};
smartLoadAll=async()=>{};render=()=>{};globalThis.requests=[];globalThis.reply={eligible:false,blockers:['Settle all loans'],loans:[],savings_balance:0,remaining_deposits:0};
sb.rpc=async(name,args)=>{requests.push({name,args});return {data:reply,error:null}};`);
await run("openMemberExit('client')");
assert.equal(run('dialog.actions.length'),1,'blocked clients have no approve action');
assert.match(run('dialog.body'),/Settle all loans/);
run(`reply={eligible:true,blockers:[],loans:[{asset_name:'<script>',status:'active',remaining:0}],savings_balance:0,remaining_deposits:0}`);
await run("openMemberExit('client')");
assert.equal(run('dialog.actions.length'),2);
assert.match(run('dialog.body'),/&lt;script&gt;/);
assert.match(run('dialog.body'),/Total retained members stays unchanged/);
run(`globalThis.approve=dialog.actions[1].onClick;document.getElementById=()=>({value:'Verified exit'});reply={approved:true,exited_at:'2026-11-29T10:00:00Z'}`);
await run('approve()');
assert.equal(run('requests.at(-1).args.p_approve'),true);
assert.equal(run('state.data.members.length'),1);
assert.equal(run('state.data.members[0].status'),'inactive');
assert.equal(run('state.data.members[0].exited_at'),'2026-11-29T10:00:00Z');
run("state.staff.role='loan_officer';globalThis.priorRequests=requests.length");
await run("openMemberExit('client')");assert.equal(run('requests.length'),run('priorRequests'));
assert.match(html,/Exited \/ inactive clients/);
console.log('PASS: exit preview, blocking checks, escaped text, server approval recheck, history retained and restricted approval.');
})().catch(e=>{console.error(e);process.exit(1)});
