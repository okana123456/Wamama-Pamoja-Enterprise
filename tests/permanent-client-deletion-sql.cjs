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
 const rpc=async(member=id(5),extra={})=>(await db.query('select pb_permanently_delete_exited_member($1,$2,$3,$4,$5,$6) r',[member,extra.del||false,extra.confirm||null,extra.hash||null,extra.request||null,extra.exported||false])).rows[0].r;
 await assert.rejects(rpc(),/formal client exit/);
 await db.query('select pb_review_member_exit($1,$2,true)',[id(5),'Confirmed exit']);
 await db.exec('set role authenticated');
 const preview=await rpc();await db.exec('reset role');assert.equal(preview.eligible,true);assert.equal(preview.row_counts['public.pb_repayments'],2);assert.equal(preview.row_counts['public.pb_members'],1);
 assert.equal((await db.query('select count(*)::int n from pb_members')).rows[0].n,3,'preview removes nothing');
 await db.exec(`create table public.pb_future_dependency(id uuid,member_id uuid references pb_members(id));`);
 await assert.rejects(rpc(),/dependency review/);await db.exec('drop table pb_future_dependency');
 const confirm={del:true,confirm:'DELETE '+id(5),hash:preview.snapshot_hash,request:'unique-delete-operation-001',exported:true};
 await assert.rejects(rpc(id(5),{...confirm,confirm:'DELETE wrong'}),/confirmation/);
 await assert.rejects(rpc(id(5),{...confirm,exported:false}),/confirmation/);
 await db.exec(`set test.uid='${id(4)}'`);await assert.rejects(rpc(),/administrator/);await db.exec(`set test.uid='${id(2)}'`);
 await assert.rejects(rpc(id(7)),/business/);
 await db.exec(`update pb_members set phone='0700000000' where id='${id(5)}'`);
 await assert.rejects(rpc(id(5),confirm),/Records changed/);
 confirm.hash=(await rpc()).snapshot_hash;
 // Direct API deletion remains protected, even with a forged session flag.
 await db.exec(`set test.deleting='true'`);await assert.rejects(db.exec(`delete from pb_members where id='${id(5)}'`),/cannot be deleted/);
 await assert.rejects(db.exec(`delete from pb_repayments where id='${id(21)}'`),/read-only|cannot be deleted/);
 // Incoming references from another client must never be silently cascaded away.
 await db.exec(`insert into pb_repayments(id,business_id,member_id,loan_id,status,amount,meeting_date) values('${id(22)}','biz','${id(6)}','${id(10)}','approved',5,current_date)`);
 await assert.rejects(rpc(),/outside this client bundle/);
 await db.exec(`delete from pb_repayments where id='${id(22)}'`);
 confirm.hash=(await rpc()).snapshot_hash;
 // An error late in deletion rolls back every earlier child deletion.
 await db.exec(`create function block_delete_test() returns trigger language plpgsql as $$begin raise exception 'Test late deletion failure';end$$;create trigger zz_test_block before delete on pb_members for each row execute function block_delete_test();`);
 await assert.rejects(rpc(id(5),confirm),/Test late deletion failure/);
 assert.equal((await db.query('select count(*)::int n from pb_repayments')).rows[0].n,2);
 assert.equal((await db.query('select count(*)::int n from wamama_delete_private.operation_context')).rows[0].n,0);
 assert.equal((await db.query('select count(*)::int n from wamama_delete_private.deletion_receipts')).rows[0].n,0);
 await db.exec('drop trigger zz_test_block on pb_members');
 assert.equal((await rpc(id(5),confirm)).deleted,true);
 assert.equal((await rpc(id(5),confirm)).already_deleted,true);
 assert.equal((await db.query('select count(*)::int n from pb_members')).rows[0].n,2);
 assert.equal((await db.query('select count(*)::int n from pb_repayments')).rows[0].n,0);
 assert.equal((await db.query('select amount from pb_savings where id=$1',[id(32)])).rows[0].amount,'900');
 assert.equal((await db.query('select count(*)::int n from wamama_exit_private.exit_history')).rows[0].n,0);
 const feed=(await db.query('select pb_member_deletion_feed() r')).rows[0].r;
 assert.equal(feed.rows.length,1);assert.equal(feed.rows[0].deleted_ids['public.pb_repayments'].length,2);
 assert.equal(JSON.stringify(feed).includes('Client A'),false,'deletion feed has IDs, not personal/history snapshots');
 const permissions=(await db.query(`select has_function_privilege('anon','public.pb_permanently_delete_exited_member(text,boolean,text,text,text,boolean)','execute') anon_allowed,has_function_privilege('authenticated','public.pb_permanently_delete_exited_member(text,boolean,text,text,text,boolean)','execute') signed_in_allowed`)).rows[0];assert.deepEqual(permissions,{anon_allowed:false,signed_in_allowed:true});
 // Financial-clearance helper is freshly evaluated even for legacy inactive accounts.
 await db.exec(`insert into pb_members(id,business_id,status,full_name) values('${id(80)}','biz','inactive','Legacy account');insert into pb_savings(id,business_id,member_id,status,amount,meeting_date) values('${id(81)}','biz','${id(80)}','approved',-6600,current_date);`);
 assert.equal((await db.query('select wamama_delete_private.check_balances($1) r',[id(80)])).rows[0].r.eligible,false,'negative savings blocks deletion clearance');
 await db.exec(`update pb_savings set amount=0 where id='${id(81)}';insert into pb_loans(id,business_id,member_id,status,total_payable,asset_name) values('${id(82)}','biz','${id(80)}','completed',100,'Unpaid but marked completed');`);
 assert.equal((await db.query('select wamama_delete_private.check_balances($1) r',[id(80)])).rows[0].r.eligible,false,'unpaid completed loan cannot pass clearance');
 await db.exec(`set role authenticated`);await assert.rejects(db.query('select * from wamama_delete_private.operation_context'),/permission denied/);await db.exec('reset role');
 await db.close();console.log('PASS: real UUID/text schema and CASCADE foreign keys, audited guards, install retry, formal-exit prerequisite, authoritative preview, tenant/role checks, exact confirmation, stale preview rejection, protected direct deletes, shared-reference denial, full rollback, scoped deletion, retry and deletion-ID feed.');
})().catch(e=>{console.error(e);process.exit(1)});
