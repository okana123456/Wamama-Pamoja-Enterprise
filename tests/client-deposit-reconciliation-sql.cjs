const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const {PGlite}=require(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const fixture=require('./fixtures/member-delete-schema.json');
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
(async()=>{
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create schema auth;create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
 create table pb_staff(id uuid primary key,auth_user_id uuid,business_id text,role text,status text,full_name text);
 create table pb_groups(id uuid primary key,business_id text,name text,officer_id uuid);
 create table pb_inventory(id uuid primary key);create table pb_meetings(id uuid primary key);
 create schema wamama_deposit_private;create schema wamama_exit_private;create schema wamama_returns_private;create schema wamama_member_cleanup_private;`);
 const grouped=new Map();for(const c of fixture.table_columns){const key=c.schema_name+'.'+c.table_name;if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(c);}
 for(const [table,cols] of grouped){const defs=cols.map(c=>`"${c.column_name}" ${c.data_type}`);if(cols.some(c=>c.column_name==='id')&&!table.includes('backup'))defs.push('primary key(id)');await db.exec(`create table ${table}(${defs.join(',')})`);}
 await db.exec(`alter table pb_repayments alter column id set default gen_random_uuid();alter table wamama_exit_private.exit_history alter column id set default gen_random_uuid();alter table wamama_exit_private.exit_history alter column approved_at set default now();`);
 for(const fk of fixture.foreign_keys)await db.exec(`alter table ${fk.source_schema}.${fk.source_table} add constraint ${fk.constraint_name} ${fk.definition}`);

 await db.exec(`create table pb_permissions(staff_id uuid,can_manage_excess_payments boolean);alter table pb_savings alter column id set default gen_random_uuid();
 insert into pb_staff values('${id(1)}','${id(2)}','biz','admin','active','Admin'),('${id(3)}','${id(4)}','biz','loan_officer','active','Officer'),('${id(8)}','${id(9)}','foreign','admin','active','Other admin');
 insert into pb_members(id,business_id,full_name,status) values('${id(5)}','biz','Client A','active'),('${id(6)}','foreign','Hidden client','active');
 insert into pb_loans(id,business_id,member_id,status,total_payable,loan_value,weekly_installment,start_date) values('${id(10)}','biz','${id(5)}','completed',100,90,10,current_date-70);
 insert into pb_repayments(id,business_id,member_id,loan_id,status,amount,meeting_date) values('${id(20)}','biz','${id(5)}','${id(10)}','approved',100,current_date-1);
 insert into pb_excess_payments(id,business_id,member_id,loan_id,original_repayment_id,status,source,payment_date,excess_amount,original_payment_amount,released_amount) values
 ('${id(30)}','biz','${id(5)}','${id(10)}','${id(20)}','pending','scheduled_prepayment',current_date-1,300,400,100),
 ('${id(31)}','biz','${id(5)}',null,null,'pending','pre_loan_deposit',current_date-1,500,500,0),
 ('${id(32)}','foreign','${id(6)}',null,null,'pending','pre_loan_deposit',current_date-1,999,999,0);
 insert into pb_prepayment_releases(id,business_id,member_id,prepayment_id,loan_id,amount) values('${id(40)}','biz','${id(5)}','${id(30)}','${id(10)}',100);
 set test.uid='${id(2)}';`);
 await db.exec(`create function public.pb_officer_book_activity(date,date) returns jsonb language sql stable security definer set search_path='' as $$select jsonb_build_object('savings',coalesce(sum(s.amount),0)) from public.pb_savings s where to_jsonb(s)->>'voided_at' is null$$`);
 const sql=fs.readFileSync(path.join(__dirname,'../wamama-client-deposit-reconciliation.sql'),'utf8');await db.exec(sql);await db.exec(sql);
 const list=async(search='',page=0)=>(await db.query('select pb_client_deposit_accounts($1,$2) r',[search,page])).rows[0].r;
 const review=async()=>(await db.query('select pb_client_deposit_review($1) r',[id(5)])).rows[0].r;
 const settle=async(dep=id(30),action='savings',amount=50,expected=200,request='reconcile-test-0001',note='Checked original receipts')=>(await db.query('select pb_reconcile_client_deposit($1,$2,$3,$4,$5,$6,$7,true) r',[dep,action,amount,expected,'Voucher-001',note,request])).rows[0].r;
 assert.equal((await list()).count,1);assert.equal((await list('Hidden')).count,0);
 assert.equal((await review()).available,700);assert.equal((await review()).potential_excess,200);
 assert.equal((await review()).deposits.find(r=>r.id===id(30)).reconciliation.issues.length,0);
 await assert.rejects(settle(id(32)),/not found/);
 await assert.rejects(settle(id(30),'savings',201),/exceeds/);
 await assert.rejects(settle(id(30),'savings',50,201),/changed/);
 await db.exec(`update pb_loans set status='active',total_payable=400 where id='${id(10)}'`);
 await assert.rejects(settle(),/reserved for outstanding/);
 await db.exec(`update pb_loans set status='completed',total_payable=100 where id='${id(10)}'`);
 let first=await settle();assert.equal(first.remaining,150);assert.equal((await settle()).already_applied,true);
 assert.equal((await db.query('select sum(amount) amount from pb_savings')).rows[0].amount,'50');
 await assert.rejects(db.exec('delete from pb_savings'),/cannot be deleted/);
 await assert.rejects(db.exec('update pb_savings set amount=1'),/cannot be edited/);
 await assert.rejects(settle(id(30),'savings',51,200),/different instructions/);
 assert.equal((await review()).deposits.find(r=>r.id===id(30)).reconciliation.issues.length,0,'partial settlement included in allocations');
 await db.exec(`update pb_loans set total_payable=100.001771300448 where id='${id(10)}'`);
 assert.equal((await review()).loan_review.outstanding,0,'fractions below half a cent do not reserve a whole cent');
 let refunded=await settle(id(30),'refund',150,150,'reconcile-test-0002');assert.equal(refunded.remaining,0);
 assert.equal((await review()).available,500);assert.equal((await review()).savings,50);
 assert.equal((await db.query('select pb_officer_book_activity(current_date,current_date) r')).rows[0].r.savings,0,'internal savings credits are not fresh cash mobilization');
 await assert.rejects(settle(id(30),'refund',1,0,'reconcile-test-0003'),/not found/);
 // A voided/missing source is held, rather than refunded as if it were genuine cash.
 await db.exec(`update pb_excess_payments set original_repayment_id='missing' where id='${id(31)}'`);
 await assert.rejects(settle(id(31),'refund',1,500,'reconcile-test-0004'),/Original cash receipt/);
 await db.exec(`update pb_excess_payments set original_repayment_id=null,released_amount=1 where id='${id(31)}'`);
 await assert.rejects(settle(id(31),'refund',1,499,'reconcile-test-0004'),/recorded allocations/);
 await db.exec(`set test.uid='${id(4)}'`);await assert.rejects(list(),/permission/);await assert.rejects(settle(),/permission/);
 await db.exec(`set test.uid='${id(9)}'`);assert.equal((await list()).rows[0].full_name,'Hidden client');await assert.rejects(review(),/not found/);
 assert.equal((await db.query("select has_function_privilege('anon','public.pb_reconcile_client_deposit(text,text,numeric,numeric,text,text,text,boolean)','execute') a")).rows[0].a,false);
 // Pagination limits the response, not the aggregate balances.
 await db.exec(`set test.uid='${id(2)}'`);
 assert.equal((await list('',1)).rows.length,0);
 await db.close();console.log('PASS: live scoped balances, reservation checks, partial savings/refunds of remaining money only, stale-balance rejection, idempotency, source/ledger mismatches, roles/tenant/anon protections and pagination.');
})().catch(e=>{console.error(e);process.exit(1)});
