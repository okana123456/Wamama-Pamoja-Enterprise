const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),code=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const node={style:{},classList:{toggle(){},add(){},remove(){}}};const box={WamamaFinance:require('../financial-rules.js'),console,Intl,Date,URL,Map,Set,Promise,AbortController,window:{addEventListener(){}},document:{addEventListener(){},getElementById(){return node},querySelector(){return null},documentElement:node},navigator:{onLine:true},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},setInterval(){},setTimeout(){return 1},clearTimeout(){},requestAnimationFrame(){},supabase:{createClient(){return {auth:{onAuthStateChange(){}}}}}};
vm.createContext(box);vm.runInContext(code.slice(0,code.indexOf('(async function boot(){')),box);const run=s=>vm.runInContext(s,box);

run(`state.staff={id:'admin',role:'admin',business_id:'biz'};canViewAllPortfolio=()=>true;can=()=>false;isSupervisorScoped=()=>false;
state.data.members=Array.from({length:2000},(_,i)=>({id:'m'+i,full_name:'Client '+i,status:'active',registered_on:'2026-01-01'}));
state.data.groups=[];state.data.staff=[];state.data.orders=[];
state.data.loans=Array.from({length:4000},(_,i)=>({id:'l'+i,member_id:'m'+(i%2000),status:'active',total_payable:1000,start_date:'2026-01-01'}));
state.data.repayments=Array.from({length:60000},(_,i)=>({id:'r'+i,member_id:'m'+(i%2000),loan_id:'l'+(i%4000),status:i%2?'approved':'rejected',amount:10,meeting_date:'2026-10-01',edit_notes:i%2?null:'Full amount held in loan prepayment account until scheduled instalments become due.'}));
state.data.savings=Array.from({length:36000},(_,i)=>({id:'s'+i,member_id:'m'+(i%2000),status:'approved',amount:20,meeting_date:'2026-10-01'}));
state.data.excessPayments=Array.from({length:18000},(_,i)=>({id:'d'+i,member_id:'m'+((2*i)%2000),original_repayment_id:'r'+(2*i),source:'scheduled_prepayment',status:'pending',excess_amount:10,released_amount:0,payment_date:'2026-10-01'}));
globalThis.depositFullScans=0;state.data.excessPayments.filter=function(...args){depositFullScans++;return Array.prototype.filter.apply(this,args)};`);
const start=Date.now(),rows=run("buildMemberActivityRows('2026-11-30')");
assert.equal(rows.length,2000);assert.equal(run('depositFullScans'),0,'held receipt lookups use one index instead of repeatedly scanning 18,000 deposits');
console.log('PASS: 2,000-client review over 118,000 ledger/loan records; indexed deposit lookups; '+(Date.now()-start)+' ms in local test.');
