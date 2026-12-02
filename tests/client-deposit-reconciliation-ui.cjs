const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),code=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const page={style:{},classList:{toggle(){},add(){},remove(){}}};const fields={page};
const box={WamamaFinance:require('../financial-rules.js'),console,Intl,Date,URL,Map,Set,Promise,AbortController,window:{addEventListener(){}},document:{addEventListener(){},getElementById:id=>fields[id]||page,querySelector(){return null},documentElement:page},navigator:{onLine:true},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},setInterval(){},setTimeout(){return 1},clearTimeout(){},requestAnimationFrame(){},crypto:{randomUUID:()=> 'fixed-test-request-0001'},supabase:{createClient(){return {auth:{onAuthStateChange(){}}}}}};
vm.createContext(box);vm.runInContext(code.slice(0,code.indexOf('(async function boot(){')),box);const run=s=>vm.runInContext(s,box);
(async()=>{
 run(`state.staff={id:'admin',business_id:'biz',role:'admin'};state._accountEpoch=1;state.view='loan_deposits';state.viewCtx={clientDeposits:true};
 globalThis.messages=[];toast=m=>messages.push(m);ensureFreshToken=async()=>true;globalThis.dialog=null;modal=o=>dialog=o;closeModal=()=>{};globalThis.calls=[];
 sb.rpc=async(name,args)=>{calls.push({name,args});return {data:{rows:Array.from({length:25},(_,i)=>({id:'m'+i,full_name:i===0?'Client <A>':'Client '+i,available:100,product:20})),count:80,available:8000},error:null}};`);
 await run('loadClientDepositScreen()');assert.equal((page.innerHTML.match(/>Review<\/button>/g)||[]).length,25);assert.match(page.innerHTML,/Client &lt;A&gt;/);assert.equal(run('calls[0].name'),'pb_client_deposit_accounts');assert.match(page.innerHTML,/80 records/);
 run(`canManageExcessPayments=()=>false;sb.rpc=()=>{throw Error('must not call')}`);await run('loadClientDepositScreen()');assert.equal(run('calls.length'),1);
 run(`canManageExcessPayments=()=>true;globalThis.resolveOld=null;sb.rpc=()=>new Promise(resolve=>resolveOld=resolve);`);
 const old=run('loadClientDepositScreen()');run('state._accountEpoch++');run(`resolveOld({data:{rows:[{id:'old-user'}],count:1},error:null})`);await old;assert.equal(run('clientDepositScreenState().data'),null,'account switch discards response');
 run(`clientDepositScreenState().memberId='client';clientDepositScreenState().data={member:{id:'client',full_name:'Example client'},count:1,available:150,product:0,savings:0,potential_excess:50,loan_review:{outstanding:100,loans:[]},deposits:[{id:'dep',status:'pending',source:'scheduled_prepayment',excess_amount:200,released_amount:50,reconciliation:{remaining:150,issues:[]}}]};openClientDepositSettlement('dep');`);
 assert.match(run('dialog.body'),/max="50" value="50.00"/,'default amount is surplus, not original amount or reserved balance');
 fields['client-deposit-amount']={value:'50'};fields['client-deposit-action']={value:'savings'};fields['client-deposit-reference']={value:'Approval-123'};fields['client-deposit-note']={value:'Receipts checked'};fields['client-deposit-verified']={checked:true};
 run(`globalThis.resolveSettlement=null;globalThis.settlementCalls=[];sb.rpc=(name,args)=>{settlementCalls.push({name,args});return new Promise(resolve=>resolveSettlement=resolve)};
 refreshExcessRelatedData=async()=>{};fetchBusinessRowsByIds=async()=>({data:[],error:null});loadClientDepositScreen=async()=>{};`);
 const first=run('dialog.actions[1].onClick()');await Promise.resolve();await run('dialog.actions[1].onClick()');assert.equal(run('settlementCalls.length'),1);
 assert.equal(run('settlementCalls[0].args.p_expected_remaining'),150);assert.equal(run('settlementCalls[0].args.p_amount'),50);
 run(`resolveSettlement({data:{remaining:100},error:null})`);await first;
 // A stale balance response must not erase the input; retries use the SAME request ID.
 run(`clientDepositScreenState().data={member:{id:'client',full_name:'Example client'},potential_excess:100,deposits:[{id:'dep',source:'pre_loan_deposit',status:'pending',reconciliation:{remaining:100,issues:[]}}]};openClientDepositSettlement('dep');globalThis.retryArgs=[];sb.rpc=async(name,args)=>{retryArgs.push(args);return {error:{message:'Available balance changed'},data:null}};`);
 await run('dialog.actions[1].onClick()');await run('dialog.actions[1].onClick()');assert.equal(run('retryArgs[0].p_request_id'),run('retryArgs[1].p_request_id'));
 assert.match(html,/onclick="openClientDepositAccounts\(\)">Client deposits &amp; reconciliation/);
 console.log('PASS: dashboard/member access, page-size UI, escaping, role gate, account-switch response isolation, surplus default, double-click lock, expected balance and stable retry request ID.');
})().catch(e=>{console.error(e);process.exit(1)});
