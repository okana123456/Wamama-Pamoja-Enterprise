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
 await db.exec(fs.readFileSync(path.join(__dirname,'../wamama-member-exit.sql'),'utf8'));
 for(const fn of fixture.guard_definitions)await db.exec(fn.definition);
 for(const t of fixture.installed_triggers){if(fixture.guard_definitions.some(f=>f.schema_name===t.function_schema&&f.function_name===t.function_name))await db.exec(`drop trigger if exists ${t.trigger_name} on ${t.schema_name}.${t.table_name};${t.definition};`);}
 const migration=fs.readFileSync(path.join(__dirname,'../wamama-permanent-client-deletion.sql'),'utf8');
 await db.exec(migration);await db.exec(migration);
 await db.exec(`insert into pb_staff values('${id(1)}','${id(2)}','biz','admin','active','Admin'),('${id(3)}','${id(4)}','biz','loan_officer','active','Officer');set test.uid='${id(2)}';
 insert into pb_members(id,business_id,status,full_name,updated_at) values('${id(5)}','biz','active','Client A',now()),('${id(6)}','biz','active','Client B',now()),('${id(7)}','other','inactive','Other business',now());
 insert into pb_loans(id,business_id,member_id,status,total_payable,weekly_installment,start_date,asset_name,expected_end_date) values('${id(10)}','biz','${id(5)}','active',100,10,current_date,'First product',current_date+100);
 insert into pb_repayments(id,business_id,member_id,loan_id,status,amount,principal,interest,meeting_date) values('${id(20)}','biz','${id(5)}','${id(10)}','approved',50,40,10,current_date),('${id(21)}','biz','${id(5)}','${id(10)}','approved',50,40,10,current_date);
 insert into pb_savings(id,business_id,member_id,status,amount,meeting_date) values('${id(30)}','biz','${id(5)}','approved',500,current_date),('${id(31)}','biz','${id(5)}','approved',-500,current_date),('${id(32)}','biz','${id(6)}','approved',900,current_date);
 insert into pb_excess_payments(id,business_id,member_id,loan_id,original_repayment_id,source,status,excess_amount,released_amount) values('${id(40)}','biz','${id(5)}','${id(10)}','${id(20)}','scheduled_prepayment','applied_to_loan',50,50);
 insert into pb_prepayment_releases(id,business_id,member_id,loan_id,prepayment_id,repayment_id,amount) values('${id(50)}','biz','${id(5)}','${id(10)}','${id(40)}','${id(21)}',50);
 insert into wamama_deposit_private.product_deposit_transfers(request_id,business_id,deposit_id,loan_id,repayment_id,amount) values('old-transfer','biz','${id(40)}','${id(10)}','${id(21)}',50);
 insert into pb_guarantors(id,business_id,member_id,full_name) values('${id(60)}','biz','${id(5)}','Next of kin');
 insert into pb_audit_log(id,business_id,entity,entity_id,action) values('${id(70)}','biz','pb_members','${id(5)}','register');`);

 await db.exec(`create table pb_permissions(staff_id uuid,can_approve_orders boolean);
 create table pb_settings(id text primary key,monthly_interest_rate numeric);insert into pb_settings values('biz_biz',2);
 delete from wamama_deposit_private.product_deposit_transfers;
 update pb_loans set loan_value=3050,total_payable=3294,weekly_installment=823.5,agreed_term_weeks=4,start_date='2026-11-27',expected_end_date='2026-12-18',status='active' where id='${id(10)}';
 update pb_repayments set amount=500,meeting_date='2026-11-27' where id='${id(20)}';
 update pb_repayments set amount=330,meeting_date='2026-11-28' where id='${id(21)}';`);
 const restructureMigration=fs.readFileSync(path.join(__dirname,'../wamama-loan-restructure-pricing.sql'),'utf8');await db.exec(restructureMigration);await db.exec(restructureMigration);
 const call=async(method=null,extra={})=>(await db.query('select pb_restructure_loan($1,$2,$3,$4,$5,$6,$7,$8,$9) r',
 [extra.loan||id(10),method,extra.weekly??220,extra.weeks??null,'2026-11-27','Correct original weekly entry',extra.hash||null,extra.request||'restructure-request-001',!!extra.apply])).rows[0].r;
 const context=await call();assert.equal(context.paid,830);assert.equal(context.loan.total_payable,3294);
 const schedule=await call('weekly');assert.equal(schedule.total_payable,3294);assert.equal(schedule.outstanding,2464);assert.equal(schedule.full_term_weeks,15);assert.equal(schedule.expected_end_date,'2027-03-05');
 await assert.rejects(call('both',{weeks:3}),/do not cover/);
 const price=await call('reprice_weekly');assert.equal(price.total_payable,3477);assert.equal(price.weekly_installment,220);assert.equal(price.full_term_weeks,16);assert.equal(price.outstanding,2647);assert.equal(price.expected_end_date,'2027-03-12');
 const term=await call('reprice_term',{weeks:12});assert.equal(term.total_payable,3416);assert.equal(term.weekly_installment,284.67);assert.equal(term.final_installment,284.63);
 await assert.rejects(call('weekly',{weekly:1}),/exceeds 96/);await assert.rejects(call('reprice_weekly',{weekly:10}),/within 96/);
 await db.exec(`set test.uid='${id(4)}'`);await assert.rejects(call(),/permission/);await db.exec(`set test.uid='${id(2)}';update pb_staff set role='supervisor' where id='${id(1)}'`);
 assert.equal((await call()).can_reprice,false);await assert.rejects(call('reprice_weekly'),/Only an administrator/);
 await db.exec(`update pb_staff set role='admin' where id='${id(1)}'`);
 await assert.rejects(call(null,{loan:id(999)}),/business/);
 const args={apply:true,hash:(await call()).snapshot_hash};
 const receiptsBefore=(await db.query('select jsonb_agg(to_jsonb(r) order by id) j from pb_repayments r')).rows[0].j;
 await db.exec(`update pb_settings set monthly_interest_rate=3 where id='biz_biz'`);await assert.rejects(call('reprice_weekly',args),/changed/);await db.exec(`update pb_settings set monthly_interest_rate=2 where id='biz_biz'`);
 await db.exec(`create function keep_wrong_price_test() returns trigger language plpgsql as $$begin new.total_payable:=old.total_payable;return new;end$$;create trigger zz_keep_wrong_price before update on pb_loans for each row execute function keep_wrong_price_test();`);
 await assert.rejects(call('reprice_weekly',args),/database rule/);assert.equal((await db.query(`select total_payable from pb_loans where id='${id(10)}'`)).rows[0].total_payable,'3294');
 await db.exec('drop trigger zz_keep_wrong_price on pb_loans');
 const applied=await call('reprice_weekly',args);assert.equal(applied.applied,true);assert.equal(applied.loan.total_payable,3477);assert.equal(applied.loan.agreed_term_weeks,16);
 assert.equal((await call('reprice_weekly',args)).already_applied,true);await assert.rejects(call('reprice_weekly',{...args,weekly:221}),/different correction/);
 assert.deepEqual((await db.query('select jsonb_agg(to_jsonb(r) order by id) j from pb_repayments r')).rows[0].j,receiptsBefore,'all payments and allocations preserved');
 assert.equal((await db.query('select count(*)::int n from wamama_restructure_private.changes')).rows[0].n,1);
 assert.equal((await db.query("select has_function_privilege('anon','public.pb_restructure_loan(text,text,numeric,integer,date,text,text,text,boolean)','execute') a")).rows[0].a,false);
 await db.close();console.log('PASS: reported example; schedule vs repricing; full-term dates and final cents; payments preserved; invalid weekly/term rejected; settings/snapshot checks; DB rule rollback; role/tenant/anon protections; idempotent audit.');
})().catch(e=>{console.error(e);process.exit(1)});
