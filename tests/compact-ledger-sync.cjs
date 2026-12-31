const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const source=html.slice(html.indexOf('let compactLedgerUnavailable='),html.indexOf('async function loadBusinessTableOptimized'));
const state={staff:{business_id:'biz'},_accountEpoch:0};
const columns=['id','member_id','loan_id','meeting_date','amount','principal','interest','status','notes','updated_at'];
const rows=Array.from({length:5003},(_,i)=>({id:String(i+1).padStart(36,'0'),member_id:'member',loan_id:'loan',meeting_date:'2026-01-01',amount:10.25,principal:10,interest:.25,status:i===0?'pending':'approved',notes:null,updated_at:'2026-01-02T00:00:00Z'}));
let revision='0',calls=[],mode='normal',server='2026-12-31T08:00:00Z';
const sb={rpc:async(name,args)=>{
  calls.push(args);assert.equal(name,'pb_compact_ledger_page');
  if(mode==='missing')return {error:{code:'PGRST202'}};
  if(mode==='denied')return {error:{code:'42501',message:'Permission denied'}};
  if(mode==='switch'){state._accountEpoch++;return {data:null};}
  if(args.p_revision!==null && args.p_revision!==revision)return {data:{version:1,revision,reset:true}};
  const selected=rows.filter(r=>(!args.p_since||r.updated_at>=args.p_since)&&(!args.p_after||r.id>args.p_after)).slice(0,args.p_limit);
  const page={version:1,reset:false,revision,checkedAt:server,columns,rows:selected.map(r=>columns.map(c=>r[c])),nextId:selected.length===args.p_limit?selected.at(-1).id:null};
  if(mode==='badcursor')page.nextId='bad';
  if(mode==='badrow')page.rows[0].pop();
  if(mode==='latefailure'&&args.p_after)return {error:{message:'Network interrupted'}};
  return {data:page,error:null};
}};
const sandbox={state,sb,Date,Map,Set,JSON,Object,Number,Promise,setTimeout,console,
  FULL_SYNC_MAX_ROWS:500000,INCREMENTAL_FULL_SYNC_MS:30*86400000,boundedFullSyncQuery:async q=>q};
vm.createContext(sandbox);vm.runInContext(source,sandbox);
const load=cached=>{sandbox.cached=cached;return vm.runInContext("fetchCompactLedgerRows('pb_repayments',cached)",sandbox);};
(async()=>{
  let first=await load(null);assert.equal(first.error,null);assert.equal(first.data.length,5003);
  assert.deepEqual(JSON.parse(JSON.stringify(first.data)),rows,'full history and old pending are unchanged');
  assert.equal(calls.length,3,'three bounded requests instead of six REST pages');
  assert.equal(first.serverCheckedAt,server);
  const rules=require('../financial-rules.js');
  const loan={id:'loan',loan_value:50000,total_payable:60000,weekly_installment:1000,start_date:'2026-01-01'};
  assert.deepEqual(rules.metrics(loan,first.data,'2026-12-31'),rules.metrics(loan,rows,'2026-12-31'),'all financial metrics equal');
  const cached={rows:first.data,ledgerRevision:first.ledgerRevision,savedAt:Date.parse(server),fullSyncAt:Date.now()};
  calls=[];let delta=await load(cached);assert.equal(calls.length,1);assert.equal(delta.data.length,5003);
  assert.equal(calls[0].p_since,'2026-12-31T07:59:30.000Z','server cursor with overlap');
  assert.equal(delta.data[0].status,'pending','old pending retained without resending it');
  rows[1]={...rows[1],status:'rejected',updated_at:server};calls=[];
  delta=await load(cached);assert.equal(delta.data[1].status,'rejected');assert.equal(delta.data.length,5003);
  rows.splice(3,1);revision='1';calls=[];
  delta=await load(cached);assert.equal(delta.fullReload,true);assert.equal(delta.data.length,5002,'deletion resets cache instead of retaining deleted rows');
  assert.deepEqual(JSON.parse(JSON.stringify(delta.data)),rows,'sync after changes equals fresh source');
  for(const bad of ['denied','badcursor','badrow','latefailure','switch']){
    mode=bad;const failed=await load(null);assert(failed.error,bad);assert.equal(failed.data.length,0,'no partial financial success: '+bad);
  }
  mode='missing';assert.equal(await load(null),null,'old deployment remains compatible');
  const plain=Buffer.byteLength(JSON.stringify(rows.slice(0,2000)));
  const packed=Buffer.byteLength(JSON.stringify({columns,rows:rows.slice(0,2000).map(r=>columns.map(c=>r[c]))}));
  console.log(JSON.stringify({test:'compact ledger transport',rows:rows.length,plainBytes:plain,packedBytes:packed,reductionPercent:Math.round(100*(1-packed/plain))}));
})().catch(e=>{console.error(e);process.exitCode=1});
