const fs=require('fs'),assert=require('node:assert/strict');
const {PGlite}=require(process.env.PGLITE_MODULE||'@electric-sql/pglite');
(async()=>{
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;
 create table pb_members(id uuid primary key,business_id text,full_name text);
 create table pb_orders(id uuid primary key,business_id text,member_id uuid,group_id text,notes text,status text,asset_name text);
 create table pb_loans(id uuid primary key,business_id text,member_id uuid,order_id uuid,group_id text,status text,asset_name text,total_payable numeric);
 insert into pb_members(id,business_id) values('00000000-0000-0000-0000-000000000001','biz'),('00000000-0000-0000-0000-000000000002','biz');`);
 const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
 const meta={source:'sold_items',rows:[{member_id:id(1)},{member_id:id(2)}]};
 await db.query('insert into pb_orders(id,business_id,member_id,group_id,notes) values($1,$2,$3,$4,$5)',[id(10),'biz',null,'group',JSON.stringify(meta)]);
 await db.exec(`insert into pb_orders(id,business_id,member_id) values('${id(11)}','biz','${id(1)}'),('${id(12)}','other','${id(1)}'),('${id(13)}','biz',null);
 insert into pb_loans values('${id(90)}','biz','${id(1)}','${id(99)}','group','active','legacy',100);`);
 const migration=fs.readFileSync(__dirname+'/../wamama-loan-order-link-integrity.sql','utf8');await db.exec(migration);await db.exec(migration);
 const insert=(n,member,order,group='group')=>db.query('insert into pb_loans values($1,$2,$3,$4,$5,$6,$7,$8)',[id(n),'biz',id(member),order===null?null:id(order),group,'active','Product',100]);
 await insert(20,1,10);await insert(21,2,10);await insert(22,1,11);await insert(23,1,null);
 await assert.rejects(insert(24,1,99),/MISSING_ORDER/);
 await assert.rejects(insert(24,2,11),/DIFFERENT_CLIENT_ORDER/);
 await assert.rejects(insert(24,1,12),/BUSINESS_MISMATCH/);
 await assert.rejects(insert(24,1,13),/UNASSIGNED_ORDER_NOT_VERIFIABLE/);
 await assert.rejects(insert(24,1,10,'wrong'),/GROUP_MISMATCH/);
 await assert.rejects(insert(24,3,10),/client does not exist/);
 await assert.rejects(db.exec(`update pb_loans set member_id='${id(2)}' where id='${id(22)}'`),/DIFFERENT_CLIENT_ORDER/);
 await assert.rejects(db.exec(`update pb_loans set order_id=null where id='${id(22)}'`),/silently cleared/);
 await assert.rejects(db.exec(`delete from pb_orders where id='${id(10)}'`),/still has linked loans/);
 await assert.rejects(db.exec(`update pb_orders set member_id='${id(1)}' where id='${id(10)}'`),/invalidate/);
 await assert.rejects(db.query('update pb_orders set notes=$1 where id=$2',[JSON.stringify({source:'sold_items',rows:[{member_id:id(1)}]}),id(10)]),/invalidate/);
 await assert.rejects(db.exec(`update pb_orders set id='${id(88)}' where id='${id(10)}'`),/ID cannot change/);
 // Current sold form workflow fills loan IDs after loan creation.
 meta.rows[0].loan_id=id(20);meta.rows[1].loan_id=id(21);
 await db.query('update pb_orders set notes=$1 where id=$2',[JSON.stringify(meta),id(10)]);
 await assert.rejects(insert(24,1,10),/CLIENT_NOT_LISTED/);
 // Historical bad links cannot be newly introduced, but ordinary servicing is not interrupted.
 await db.exec(`update pb_loans set status='completed' where id='${id(90)}';update pb_orders set status='fulfilled' where id='${id(10)}'`);
 assert.equal((await db.query(`select total_payable from pb_loans where id='${id(90)}'`)).rows[0].total_payable,'100');
 assert.equal((await db.query("select has_function_privilege('authenticated','wamama_order_private.guard_loan_link()','execute') a")).rows[0].a,false);
 // Audit executes against mixed UUID/text identities and classifies grouped forms correctly.
 const audit=await db.query("select wamama_order_private.link_kind(to_jsonb(l),to_jsonb(o)) kind,count(*)::int n from pb_loans l left join pb_orders o on o.id=l.order_id group by kind");
 assert.equal(audit.rows.find(r=>r.kind==='VALID_SHARED_SOLD_FORM').n,2);
 assert.equal(audit.rows.find(r=>r.kind==='MISSING_ORDER').n,1);
 await db.exec(`delete from pb_loans where order_id='${id(10)}';delete from pb_orders where id='${id(10)}'`);
 await db.close();console.log('PASS: valid individual and multi-client sold forms; missing/wrong-client/cross-business/group/loan ID links blocked; parent changes/deletion protected; current form workflow and legacy servicing preserved; audit runs; rerunnable and API-restricted.');
})().catch(e=>{console.error(e);process.exit(1)});
