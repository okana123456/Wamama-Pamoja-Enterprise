const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8'),code=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const node={style:{},classList:{toggle(){},add(){},remove(){}}};const box={WamamaFinance:require('../financial-rules.js'),console,Intl,Date,URL,Map,Set,Promise,AbortController,window:{addEventListener(){}},document:{addEventListener(){},getElementById(){return node},querySelector(){return null},documentElement:node},navigator:{onLine:true},localStorage:{getItem(){return null},setItem(){},removeItem(){}},sessionStorage:{getItem(){return null},setItem(){},removeItem(){}},setInterval(){},setTimeout(){return 1},clearTimeout(){},requestAnimationFrame(){},supabase:{createClient(){return {auth:{onAuthStateChange(){}}}}}};
vm.createContext(box);vm.runInContext(code.slice(0,code.indexOf('(async function boot(){')),box);const run=s=>vm.runInContext(s,box);

run(`state.staff={id:'admin',role:'admin',business_id:'biz'};canViewAllPortfolio=()=>true;can=()=>false;isSupervisorScoped=()=>false;
state.data.staff=[{id:'officer',full_name:'Officer'}];state.data.groups=[{id:'group',name:'Group',officer_id:'officer'}];
state.data.members=[
 {id:'saver',full_name:'Still saving',status:'active',registered_on:'2026-06-01',group_id:'group'},
 {id:'new',full_name:'New client',status:'active',registered_on:'2026-11-29',group_id:'group'},
 {id:'dormant',full_name:'Review candidate',status:'active',registered_on:'2026-06-01',group_id:'group'},
 {id:'exited',full_name:'Formal exit',status:'inactive',registered_on:'2026-06-01',exited_at:'2026-11-20',group_id:'group'},
 {id:'legacy',full_name:'Old deactivation',status:'inactive',registered_on:'2026-06-01',group_id:'group'},
 {id:'blocked',full_name:'Unpaid completed',status:'active',registered_on:'2026-06-01',group_id:'group'}];
state.data.loans=[{id:'ls',member_id:'saver',status:'completed',total_payable:100,start_date:'2026-06-01'},
 {id:'ld',member_id:'dormant',status:'completed',total_payable:100,start_date:'2026-06-01'},
 {id:'lb',member_id:'blocked',status:'completed',total_payable:200,start_date:'2026-06-01'}];
state.data.repayments=[{id:'p1',member_id:'saver',loan_id:'ls',status:'approved',amount:100,meeting_date:'2026-10-01'},
 {id:'p2',member_id:'dormant',loan_id:'ld',status:'approved',amount:60,meeting_date:'2026-07-01'},
 {id:'p3',member_id:'dormant',loan_id:'ld',status:'approved',amount:40,meeting_date:'2026-08-01',notes:'Scheduled prepayment release: deposit'},
 {id:'p4',member_id:'dormant',loan_id:'ld',status:'approved',amount:0,meeting_date:'2026-11-29',notes:'Auto-deducted from pre-loan product deposit:'}];
state.data.savings=[{id:'s1',member_id:'saver',status:'approved',amount:500,meeting_date:'2026-11-29'},
 {id:'s2',member_id:'legacy',status:'approved',amount:100,meeting_date:'2026-11-28'}];state.data.orders=[];state.data.excessPayments=[];
globalThis.reviewRows=buildMemberActivityRows('2026-11-30');`);
const row=id=>run(`reviewRows.find(r=>r.id==='${id}')`);
assert.equal(row('saver').relationship,'Active');assert.equal(row('saver').lastSaving,'2026-11-29');assert.equal(row('saver').financiallyClear,false,'savings are an unresolved obligation, not an inactive indicator');
assert.equal(row('dormant').relationship,'Active','activity filters never mark an account inactive');
assert.equal(row('dormant').lastRepayment,'2026-07-01','internal allocations are not new cash');assert.equal(row('dormant').lastLoanCleared,'2026-08-01','derived paid-off date');
assert.deepEqual(Array.from(run("memberActivityFilteredRows(reviewRows,{view:'settled'})"),r=>r.id),['saver','dormant'],'settled loans can coexist with active saving');
assert.deepEqual(Array.from(run("memberActivityFilteredRows(reviewRows,{view:'review'})"),r=>r.id),['dormant'],'new clients and recent savers are excluded from the review shortcut');
assert.equal(row('legacy').relationship,'Deactivated — exit not confirmed');assert.equal(row('exited').relationship,'Exited / inactive');
assert.equal(row('blocked').blockingLoans,1,'completed status does not conceal an outstanding balance');
assert.deepEqual(Array.from(run("memberActivityFilteredRows(reviewRows,{registeredBefore:'2026-06-01',savingBefore:'2026-11-01',clearedBefore:'2026-08-01'})"),r=>r.id),['dormant']);
assert.equal(run("memberActivityFilteredRows(reviewRows,{officer:'other'}).length"),0);
run(`state.data.savings.push({id:'pending',member_id:'dormant',status:'pending',amount:50,meeting_date:'2026-11-30'})`);
assert.equal(run("buildMemberActivityRows('2026-11-30').find(r=>r.id==='dormant').financiallyClear"),false,'pending savings block exit readiness');
run(`state.data.savings=[];state.data.repayments=[];state.data.loans=[];state.data.members=Array.from({length:80},(_,i)=>({id:'m'+i,full_name:'Client '+i,status:'active',registered_on:'2026-06-01',group_id:'group'}));
memberActivityReady=()=>true;globalThis.sheets=[];globalThis.exports=[];globalThis.XLSX={utils:{book_new:()=>({}),json_to_sheet:rows=>rows,book_append_sheet:(book,rows,name)=>sheets.push({rows,name})},writeFile:(book,name)=>exports.push(name)};
exportMemberActivityReport();`);
assert.equal(run('sheets[0].rows.length'),80,'Excel includes all filtered rows, not just one page');
run(`document.getElementById=()=>({innerHTML:'',addEventListener(){}});globalThis.rendered='';globalThis.element={innerHTML:'',addEventListener(){}};document.getElementById=()=>element;pageMemberActivityReview();`);
assert.equal((run('element.innerHTML').match(/go\('memberProfile'/g)||[]).length,25,'screen limited to 25 client rows');
assert.match(run('element.innerHTML'),/Group attendance is not inferred/);
console.log('PASS: savings preserve active relationship, formal exits distinguished from legacy deactivation, derived closure date, internal-transfer exclusion, settled-with-savings filter, new-member protection, date/officer filters, blocked balances and pending records, 25-row pages and complete Excel export.');

(async()=>{
run(`state.data.members=[{id:'refund',full_name:'Refund client',status:'active'}];state.data.loans=[];state.data.savings=[{id:'saving',member_id:'refund',status:'approved',amount:500}];
ensureFreshToken=async()=>true;audit=()=>{};render=()=>{};closeModal=()=>{};toast=()=>{};globalThis.dialog=null;modal=opts=>dialog=opts;
globalThis.refundFields={'refund-amount':{value:'500'},'refund-date':{value:'2026-11-30'},'refund-notes':{value:'Requested refund'}};document.getElementById=id=>refundFields[id];
globalThis.writes=[];sb.from=table=>({insert(row){writes.push({table,row});return {select(){return {single:async()=>({data:{id:'refund-row',...row},error:null})}}}},update(){throw new Error('Refund must not change client status')}});
openSavingsRefundAndClose('refund');`);
assert.equal(run('dialog.title'),'Refund savings');await run('dialog.actions[1].onClick()');
assert.equal(run('state.data.members[0].status'),'active','refunding savings does not automatically exit the client');assert.equal(run('writes.length'),1);
console.log('PASS: a savings refund records cash movement without deactivating or exiting the client.');
})().catch(e=>{console.error(e);process.exit(1)});
