const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),code=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const node={style:{},classList:{toggle(){},add(){},remove(){}}};const box={WamamaFinance:require('../financial-rules.js'),console,Intl,Date,URL,Map,Set,Promise,AbortController,window:{addEventListener(){}},document:{addEventListener(){},getElementById(){return node},querySelector(){return null},documentElement:node},navigator:{onLine:true},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},setInterval(){},setTimeout(){return 1},clearTimeout(){},requestAnimationFrame(){},supabase:{createClient(){return {auth:{onAuthStateChange(){}}}}}};
vm.createContext(box);vm.runInContext(code.slice(0,code.indexOf('(async function boot(){')),box);const run=s=>vm.runInContext(s,box);

(async()=>{
run(`globalThis.calls=[];globalThis.timers=[];setTimeout=fn=>{timers.push(fn);return timers.length};
refreshFinancialSnapshot=async(ids,options)=>{calls.push({ids,options})};scheduleRealtimeRender=()=>{};`);
run('scheduleFinancialSnapshotRefresh();scheduleFinancialSnapshotRefresh()');
assert.equal(run('timers.length'),1,'burst is combined');await run('timers.shift()()');
assert.equal(run('calls[0].ids'),null);assert.equal(run('calls[0].options.incremental'),true,'portfolio-wide event asks only for changes');
run("scheduleFinancialSnapshotRefresh('a');scheduleFinancialSnapshotRefresh('b')");await run('timers.shift()()');
assert.deepEqual(Array.from(run('calls[1].ids')),['a','b']);assert.equal(run('calls[1].options.incremental'),false,'specific loans get full authoritative verification');
run("scheduleFinancialSnapshotRefresh('a');scheduleFinancialSnapshotRefresh()");await run('timers.shift()()');
assert.equal(run('calls[2].ids'),null);assert.equal(run('calls[2].options.incremental'),true,'assignment update takes precedence without a full snapshot');
run('financialRefreshPromise=Promise.resolve(true);scheduleFinancialSnapshotRefresh()');await run('timers.shift()()');
assert.equal(run('calls.length'),3,'overlap defers instead of duplicating');run('financialRefreshPromise=null');await run('timers.shift()()');
assert.equal(run('calls[3].options.incremental'),true);
console.log('PASS: realtime bursts combined; whole-portfolio updates use deltas; targeted balances remain fully verified; overlapping requests are deferred.');
})().catch(e=>{console.error(e);process.exit(1)});
