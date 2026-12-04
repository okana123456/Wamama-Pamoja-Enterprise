const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const code=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
new vm.Script(code);
const elements={};
const node=()=>({value:'',max:'0',innerHTML:'',textContent:'',style:{},dataset:{},addEventListener(){},classList:{toggle(){},add(){},remove(){}}});
const element=id=>elements[id]||(elements[id]=node());
const sandbox={WamamaFinance:require('../financial-rules.js'),console,Intl,Date,URL,Map,Set,Promise,
  window:{addEventListener(){}},document:{addEventListener(){},getElementById:element,querySelector(){return null},documentElement:node()},
  navigator:{onLine:true},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},
  setInterval(){},setTimeout(){return 1},clearTimeout(){},requestAnimationFrame(){},
  supabase:{createClient(){return {auth:{onAuthStateChange(){}}}}}};
vm.createContext(sandbox);
vm.runInContext(code.slice(0,code.indexOf('(async function boot(){')),sandbox);
const run=s=>vm.runInContext(s,sandbox);

const context={loan:{id:'example-loan',member_id:'example-client',loan_value:3050,total_payable:3294,weekly_installment:823.5,agreed_term_weeks:4,start_date:'2026-11-27',status:'active'},paid:830,monthly_rate:2,can_reprice:true,snapshot_hash:'context-hash'};
sandbox.context=context;
let q=run("calculateLoanRestructure(context,{method:'weekly',weekly:220,weeks:3,startDate:'2026-11-27'})");assert.equal(q.total,3294);assert.equal(q.weeks,15);assert.equal(q.outstanding,2464);assert.equal(q.end,'2027-03-05');
assert.throws(()=>run("calculateLoanRestructure(context,{method:'both',weekly:220,weeks:3,startDate:'2026-11-27'})"),/does not cover/);
q=run("calculateLoanRestructure(context,{method:'reprice_weekly',weekly:220,startDate:'2026-11-27'})");assert.equal(q.total,3477);assert.equal(q.weeks,16);assert.equal(q.outstanding,2647);assert.equal(q.finalPayment,177);
q=run("calculateLoanRestructure(context,{method:'reprice_term',weeks:12,startDate:'2026-11-27'})");assert.equal(q.total,3416);assert.equal(q.weekly,284.67);assert.equal(q.finalPayment,284.63);
assert.equal(run("calculateLoanRestructure({...context,loan:{...context.loan,loan_value:2450}},{method:'reprice_term',weeks:12,startDate:'2026-11-27'}).total"),2744);
assert.equal(run("calculateLoanRestructure({...context,loan:{...context.loan,loan_value:5350}},{method:'reprice_term',weeks:20,startDate:'2026-11-27'}).total"),6206);
assert.throws(()=>run("calculateLoanRestructure({...context,can_reprice:false},{method:'reprice_weekly',weekly:220,startDate:'2026-11-27'})"),/permission/);
(async()=>{
 run(`state.staff={id:'admin',role:'admin',business_id:'biz'};state._accountEpoch=1;state.data.loans=[{...context.loan}];state.data.members=[{id:'example-client',full_name:'Example Client'}];
 globalThis.dialog=null;modal=o=>dialog=o;toast=()=>{};ensureFreshToken=async()=>true;globalThis.calls=[];globalThis.crypto={randomUUID:()=> 'restructure-ui-request-001'};
 sb.rpc=async(name,args)=>{calls.push({name,args});return {data:context,error:null}};`);
 await run('openLoanRestructure(state.data.loans[0])');assert.match(run('dialog.body'),/Correct original weekly amount AND recalculate total/);
 element('lr-method').value='reprice_weekly';element('lr-weekly').value='220';element('lr-term').value='3';element('lr-date').value='2026-11-27';element('lr-reason').value='Wrong original weekly entry';
 run('lrUpdatePreview()');assert.match(element('lr-preview').innerHTML,/3,477/);assert.match(element('lr-preview').innerHTML,/2,647/);assert.match(element('lr-preview').innerHTML,/16 weeks/);
 run(`globalThis.complete=null;globalThis.snapshots=0;globalThis.releaseOld=null;financialRefreshPromise=new Promise(resolve=>releaseOld=resolve);
 sb.rpc=(name,args)=>{calls.push({name,args});return new Promise(resolve=>complete=resolve)};
 cacheDataKey=()=>{};audit=()=>{};invalidateCollectionComplianceCache=()=>{};closeModal=()=>{};refreshVisiblePage=()=>{};
 refreshFinancialSnapshot=async ids=>{snapshots++;state._portfolioDataVerified=true;return true};`);
 const first=run('dialog.actions[1].onClick()');await Promise.resolve();await run('dialog.actions[1].onClick()');assert.equal(run('calls.length'),2,'one read plus one mutation, double click ignored');
 assert.equal(run('calls[1].args.p_expected_hash'),'context-hash');assert.equal(run('calls[1].args.p_weekly'),220);assert.equal(run('calls[1].args.p_weeks'),null);
 run(`complete({data:{applied:true,loan:{...context.loan,total_payable:3477,weekly_installment:220,agreed_term_weeks:16,expected_end_date:'2027-03-12'},total_payable:3477,paid:830,outstanding:2647,weekly_installment:220},error:null})`);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(run('snapshots'),0,'wait for pre-write snapshot before requesting corrected balance');
 run('releaseOld(true)');await first;assert.equal(run('snapshots'),1);assert.equal(run('state.data.loans[0].total_payable'),3477);assert.equal(run('state.data.loans[0].weekly_installment'),220);
 assert.equal(run('state.data.repayments.length'),0,'UI creates no new payment rows');
 console.log('PASS: schedule versus pricing parity, contradictory term rejection, full-term/end-date/rounding example, permission gate, live context, real preview, one mutation, paid preservation and fresh post-write snapshot.');
})().catch(e=>{console.error(e);process.exit(1)});
