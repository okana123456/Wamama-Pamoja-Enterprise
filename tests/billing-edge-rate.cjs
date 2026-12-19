const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {stripTypeScriptTypes}=require('node:module');
const business='b3462eea-1c92-4411-9507-fb6c0b31ba28';
let handler,transaction,writes=[],cycleError=false;
const client={from(table){let op='read',value;const q={select(){return this},eq(){return this},neq(){return this},
 maybeSingle(){return Promise.resolve({data:transaction,error:null})},update(v){op='update';value=v;return this},
 upsert(v){op='upsert';value=v;return this},then(resolve,reject){if(op!=='read')writes.push({table,op,value});return Promise.resolve({error:cycleError&&table==='pb_billing_cycles'?{message:'write failed'}:null}).then(resolve,reject);}};return q;}};
function load(file){const ts=fs.readFileSync(file,'utf8').replace(/^\s*import [^\n]*\n/,'');const code=stripTypeScriptTypes(ts,{mode:'strip'});const ctx={createClient:()=>client,Deno:{env:{get:()=> 'server-only-test-value'},serve:fn=>handler=fn},Response,Date,Intl,console:{error(){}},Number,String};vm.createContext(ctx);vm.runInContext(code,ctx);return ctx;}
const context=load('supabase/functions/billing-payment-callback/index.ts');
const payload=(amount=10000,result=0)=>({Body:{stkCallback:{CheckoutRequestID:'checkout',MerchantRequestID:'merchant',ResultCode:result,CallbackMetadata:{Item:[{Name:'Amount',Value:amount},{Name:'MpesaReceiptNumber',Value:'receipt'},{Name:'PhoneNumber',Value:254700000000}]}}}});
async function call(body){writes=[];return handler({method:'POST',json:async()=>body});}
(async()=>{
 transaction={id:'tx',business_id:business,billing_month:'2027-01-01',amount:10000,phone:'254700000000',merchant_request_id:'merchant',status:'pending'};
 assert.equal((await call(payload())).status,200);assert.equal(writes[0].table,'pb_billing_cycles');assert.equal(writes[0].value.amount,10000);assert.equal(writes[0].value.status,'paid');
 for(const amount of [6000,null,0,9999,10001]){assert.equal((await call(payload(amount))).status,400);assert.equal(writes.length,0);}
 transaction.amount=6000;assert.equal((await call(payload(6000))).status,400,'old January request cannot unlock Gold');
 transaction.billing_month='2026-12-01';assert.equal((await call(payload(6000))).status,200,'December callback retains December price');
 transaction.status='paid';assert.equal((await call(payload(0,1032))).status,200);assert.equal(writes.length,0,'late failure cannot undo payment');
 transaction.status='pending';assert.equal((await call(payload(0,1032))).status,200);assert(!writes.some(w=>w.table==='pb_billing_cycles'),'failed payment cannot unlock');
 cycleError=true;assert.equal((await call(payload(6000))).status,500);assert(!writes.some(w=>w.table==='pb_billing_transactions'),'failed cycle write remains retryable');
 cycleError=false;
 const startContext=load('supabase/functions/start-billing-payment/index.ts');
  assert.equal(vm.runInContext("amountForBillingMonth('b3462eea-1c92-4411-9507-fb6c0b31ba28','2026-12-01')",startContext),6000);
  assert.equal(vm.runInContext("amountForBillingMonth('b3462eea-1c92-4411-9507-fb6c0b31ba28','2027-01-01')",startContext),10000);
 console.log('PASS: Edge Function syntax, January/December amounts, missing/short/overpayment refusal, paid replay protection, failed-payment lock and database error retry.');
})().catch(e=>{console.error(e);process.exitCode=1;});
