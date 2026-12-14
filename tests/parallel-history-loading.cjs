const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const start=html.indexOf('const PARALLEL_HISTORY_TABLES=');
const code=html.slice(start,html.indexOf('async function fetchPagedBusinessRows',start));
const ids=['00000000','00000001','3fffffff','40000000','40000001','7fffffff','80000000','80000001','bfffffff','c0000000','c0000001','ffffffff'].map(v=>v+'-0000-0000-0000-000000000000');
const rows=ids.map((id,i)=>({id,business_id:'biz',amount:i+0.25}));
rows.push({id:'10000000-0000-0000-0000-000000000000',business_id:'other',amount:999});
let active=0,peak=0,fail=false,changeAccount=false;
const state={staff:{business_id:'biz'},_accountEpoch:0};
const sb={from(table){
  const filters=[];let limit=2;
  const query={select(){return this},order(){return this},limit(n){limit=n;return this},
    eq(k,v){filters.push(r=>r[k]===v);return this},gt(k,v){filters.push(r=>r[k]>v);return this},
    gte(k,v){filters.push(r=>r[k]>=v);return this},lt(k,v){filters.push(r=>r[k]<v);return this},
    then(resolve,reject){active++;peak=Math.max(peak,active);return new Promise(done=>setImmediate(()=>{
      active--;if(changeAccount){state._accountEpoch++;changeAccount=false;}
      done(fail?{data:null,error:{message:'Connection failed'}}:{data:rows.filter(r=>filters.every(f=>f(r))).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit),error:null});
    })).then(resolve,reject);}};
  return query;
}};
const sandbox={state,sb,Promise,Set,FULL_SYNC_PAGE_SIZE:2,FULL_SYNC_MAX_ROWS:1000,SAFE_INVENTORY_COLUMNS:'id',console};
vm.createContext(sandbox);vm.runInContext(code,sandbox);
(async()=>{
  const results=await vm.runInContext("Promise.all(['pb_savings','pb_repayments','pb_excess_payments'].map(fetchBusinessTableRows))",sandbox);
  for(const result of results){assert.equal(result.error,null);assert.deepEqual(Array.from(result.data,r=>r.id),ids);assert.deepEqual(Array.from(result.data,r=>r.amount),ids.map((_,i)=>i+0.25));}
  assert.equal(peak,4,'parallel transfers are globally bounded');
  assert.equal(active,0);
  fail=true;const failure=await vm.runInContext("fetchBusinessTableRows('pb_savings')",sandbox);
  assert(failure.error);assert.equal(failure.data.length,0,'never return a partial ledger as success');
  fail=false;changeAccount=true;
  const cancelled=await vm.runInContext("fetchBusinessTableRows('pb_repayments')",sandbox);
  assert(cancelled.error);assert.equal(cancelled.data.length,0);
  const regular=await vm.runInContext("fetchBusinessTableRows('pb_members')",sandbox);
  assert.equal(regular.data.length,ids.length,'non-history tables retain exact keyset behavior');
  console.log('PASS: complete range boundaries, no duplicates/gaps, money unchanged, tenant scope, four-request cap, failed-ledger refusal and account-switch cancellation.');
})().catch(e=>{console.error(e);process.exitCode=1;});
