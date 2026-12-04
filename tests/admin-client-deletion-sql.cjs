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

 const directSql=fs.readFileSync(path.join(__dirname,'../wamama-admin-client-deletion.sql'),'utf8');await db.exec(directSql);await db.exec(directSql);
 await db.exec(`update pb_savings set amount=700 where id='${id(30)}';update pb_loans set total_payable=400 where id='${id(10)}';update pb_excess_payments set excess_amount=1000,released_amount=50,status='pending' where id='${id(40)}';`);
 const rpc=async(member=id(5),extra={})=>(await db.query('select pb_admin_delete_client($1,$2,$3,$4,$5) r',[member,!!extra.del,!!extra.confirm,extra.hash||null,extra.request||null])).rows[0].r;
 const review=await rpc();assert.equal(review.eligible,true);assert.equal(review.savings_balance,200);assert.equal(review.remaining_deposits,950);assert.equal(review.outstanding_loans,300);
 assert.equal(review.export_data,undefined,'preview sends only IDs and impact, not full history/export');
 const args={del:true,confirm:true,hash:review.snapshot_hash,request:'direct-delete-request-001'};
 await assert.rejects(rpc(id(5),{...args,confirm:false}),/Confirm/);
 await db.exec(`set test.uid='${id(4)}'`);await assert.rejects(rpc(),/administrator/);await db.exec(`set test.uid='${id(2)}'`);
 await assert.rejects(rpc(id(7)),/business/);
 await db.exec(`update pb_members set phone='0700000000' where id='${id(5)}'`);await assert.rejects(rpc(id(5),args),/Records changed/);
 // Another client's linked repayment must still prevent deleting their money by cascade.
 await db.exec(`insert into pb_repayments(id,business_id,member_id,loan_id,status,amount,meeting_date) values('${id(22)}','biz','${id(6)}','${id(10)}','approved',5,current_date)`);
 await assert.rejects(rpc(),/outside this client bundle/);await db.exec(`delete from pb_repayments where id='${id(22)}'`);
 // A group form may remain shared; it is not part of this client's owned orders.
 await db.exec(`insert into pb_orders(id,business_id,member_id,notes)values('${id(90)}','biz',null,'Legacy group form');update pb_loans set order_id='${id(90)}' where id='${id(10)}';
 insert into pb_loans(id,business_id,member_id,order_id,status,total_payable,asset_name)values('${id(91)}','biz','${id(6)}','${id(90)}','active',500,'Other client loan');`);
 const parentBefore=(await db.query(`select to_jsonb(o) j from pb_orders o where id='${id(90)}'`)).rows[0].j;
 const otherBefore=(await db.query(`select to_jsonb(l) j from pb_loans l where id='${id(91)}'`)).rows[0].j;
 args.hash=(await rpc()).snapshot_hash;
 await db.exec(`create function block_direct_delete_test() returns trigger language plpgsql as $$begin raise exception 'Late failure test';end$$;create trigger zz_block_direct_delete before delete on pb_members for each row execute function block_direct_delete_test();`);
 await assert.rejects(rpc(id(5),args),/Late failure/);
 assert.equal((await db.query('select count(*)::int n from pb_repayments')).rows[0].n,2,'all partial deletion rolls back');
 assert.equal((await db.query('select count(*)::int n from wamama_delete_private.operation_context')).rows[0].n,0);
 await db.exec('drop trigger zz_block_direct_delete on pb_members');
 assert.equal((await rpc(id(5),args)).deleted,true);assert.equal((await rpc(id(5),args)).already_deleted,true);
 assert.equal((await db.query('select count(*)::int n from pb_members')).rows[0].n,2);
 assert.deepEqual((await db.query(`select to_jsonb(o) j from pb_orders o where id='${id(90)}'`)).rows[0].j,parentBefore);
 assert.deepEqual((await db.query(`select to_jsonb(l) j from pb_loans l where id='${id(91)}'`)).rows[0].j,otherBefore);
 assert.equal((await db.query('select amount from pb_savings where id=$1',[id(32)])).rows[0].amount,'900');
 const feed=(await db.query('select pb_member_deletion_feed() r')).rows[0].r;assert.equal(feed.rows.length,1);assert.equal(JSON.stringify(feed).includes('Client A'),false);
 assert.equal((await db.query("select has_function_privilege('anon','public.pb_admin_delete_client(text,boolean,boolean,text,text)','execute') a")).rows[0].a,false);
 // Legacy inactive status needs no formal exit and a pending registration is still an explicit admin decision.
 await db.exec(`insert into pb_members(id,business_id,status,full_name)values('${id(80)}','biz','inactive','Legacy inactive');insert into pb_savings(id,business_id,member_id,status,amount)values('${id(81)}','biz','${id(80)}','approved',-100);`);
 let inactive=await rpc(id(80));assert.equal(inactive.savings_balance,-100);assert.equal((await rpc(id(80),{del:true,confirm:true,hash:inactive.snapshot_hash,request:'direct-delete-request-002'})).deleted,true);
 await db.close();console.log('PASS: real schema/guards; explicit admin deletion despite savings/deposits/unpaid loans/legacy status; no export/formal exit prerequisite; role/tenant/confirmation/stale checks; shared-parent and other-client preservation; full rollback, idempotency and deletion feed.');
})().catch(e=>{console.error(e);process.exit(1)});
