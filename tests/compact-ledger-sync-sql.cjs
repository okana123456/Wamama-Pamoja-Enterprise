const {PGlite}=require(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
  const db=new PGlite();const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema public,auth to authenticated;
    create table pb_staff(id uuid primary key,auth_user_id uuid,business_id text,status text);
    grant select on pb_staff to authenticated;
    insert into pb_staff values('${id(1)}','${id(1)}','biz','active'),('${id(2)}','${id(2)}','other','active'),('${id(3)}','${id(3)}','biz','inactive');`);
  for(const table of ['pb_savings','pb_repayments','pb_excess_payments']){
    await db.exec(`create table ${table}(id uuid primary key,business_id text,member_id uuid,status text,amount numeric,notes text,updated_at timestamptz not null default now());
      alter table ${table} enable row level security;
      grant select on ${table} to authenticated;
      create policy tenant on ${table} for select to authenticated using(business_id=(select business_id from pb_staff where auth_user_id=auth.uid()));
      insert into ${table} select ('00000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid,'biz','${id(99)}',case when i=1 then 'pending' else 'approved' end,10.25,null,'2026-01-01' from generate_series(1,4001) i;
      insert into ${table} values('${id(9000)}','other','${id(99)}','approved',99999,'private',now());`);
  }
  const sql=fs.readFileSync(path.join(__dirname,'../wamama-compact-ledger-sync.sql'),'utf8');
  await db.exec(sql);await db.exec(sql);
  const call=async(user,table,after=null,since=null,revision=null)=>{
    await db.query(`select set_config('request.jwt.claim.sub',$1,false)`,[user]);await db.exec('set role authenticated');
    try{return (await db.query('select pb_compact_ledger_page($1,$2,$3,$4,2000) result',[table,since,after,revision])).rows[0].result;}
    finally{await db.exec('reset role');}
  };
  for(const table of ['pb_savings','pb_repayments','pb_excess_payments']){
    let after=null,packed=[],columns;
    do{const page=await call(id(1),table,after);columns=page.columns;packed.push(...page.rows);after=page.nextId;}while(after);
    const original=(await db.query(`select * from ${table} where business_id='biz' order by id`)).rows;
    assert.equal(packed.length,4001,'not cut off at API 1000 row limit');
    const amount=columns.indexOf('amount'),status=columns.indexOf('status');
    assert.equal(packed[0][status],'pending');assert.equal(packed.reduce((s,r)=>s+Number(r[amount]),0),original.reduce((s,r)=>s+Number(r.amount),0));
    assert.equal((await call(id(2),table)).rows.length,1,'tenant filtering remains in force');
    assert.equal((await call(id(1),table,null,'2026-12-01','0')).rows.length,0,'no-change response contains no history');
    await db.query(`delete from ${table} where id=$1`,[id(1)]);
    assert.equal((await call(id(1),table,null,null,'0')).reset,true,'hard deletion invalidates cache');
  }
  for(const user of [id(3),id(4)])await assert.rejects(call(user,'pb_savings'),/Active staff account required/);
  await assert.rejects(call(id(1),'pb_staff'),/Unsupported ledger/);
  await db.exec('set role anon');await assert.rejects(db.query("select pb_compact_ledger_page('pb_savings')"),/permission denied/);await db.exec('reset role');
  await db.exec('set role authenticated');await assert.rejects(db.exec("update pb_ledger_delete_versions set revision=0"),/permission denied/);await db.exec('reset role');
  console.log('PASS: repeatable SQL, unchanged amounts, full pagination, old pending, tenant/RLS enforcement, denied inactive/unknown/anonymous callers, protected delete revisions.');
  await db.close();
})().catch(e=>{console.error(e);process.exitCode=1});
