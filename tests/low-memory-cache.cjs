const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const load=html.slice(html.indexOf('async function loadBusinessTableOptimized('),html.indexOf('async function loadOptimizedTablesWithLimit('));
const hydrate=html.slice(html.indexOf('async function hydrateDataFromFinancialCache('),html.indexOf('let scheduledDepositRelease='));
const rows=[{id:'original',amount:100}],cached={rows,fullSyncAt:123,savedAt:456,ledgerRevision:'0'};
const state={_accountEpoch:0,data:{savings:[],purchases:[],purchaseLines:[]}};
let reads=0,active=0,peak=0,writes=[];
const box={state,Date,Map,Set,Array,Number,Promise,INCREMENTAL_CACHE_TABLES:new Set(['pb_savings','pb_repayments']),
  readFinancialCache:async()=>{reads++;peak=Math.max(peak,++active);await Promise.resolve();active--;return cached;},
  writeFinancialCache:async(...args)=>writes.push(args),
  fetchCompactLedgerRows:async(_table,entry)=>({data:entry.rows,error:null,fullReload:false,ledgerRevision:'0',serverCheckedAt:'2026-12-31T08:00:00Z'}),
  applySupervisorDataScope(){},render(){}};
vm.createContext(box);vm.runInContext(load+hydrate,box);
(async()=>{
  await vm.runInContext("hydrateDataFromFinancialCache(['pb_savings','pb_repayments'],{pb_savings:'savings',pb_repayments:'repayments'})",box);
  assert.equal(reads,2);assert.equal(peak,1,'large IndexedDB clones are sequential');
  await vm.runInContext("loadBusinessTableOptimized('pb_savings')",box);
  assert.equal(reads,2,'sync reuses hydrated rows instead of another IndexedDB clone');
  assert.strictEqual(writes[0][1],rows);assert.equal(writes[0][4],Date.parse('2026-12-31T08:00:00Z'),'persist server cursor');
  assert.equal(state._hydratedTableCaches.has('pb_savings'),false,'release hydration metadata once consumed');
  state.data.savings=[{id:'new-account'}];box.readFinancialCache=async()=>{state._accountEpoch++;return cached;};
  await vm.runInContext("hydrateDataFromFinancialCache(['pb_savings'],{pb_savings:'savings'})",box);
  assert.equal(state.data.savings[0].id,'new-account','cancelled hydration cannot replace a new account');
  console.log('PASS: sequential cache reads, no second ledger clone, server cursor persistence, account-switch cancellation.');
})().catch(e=>{console.error(e);process.exitCode=1});
