-- Install only: checked, single-client permanent deletion. No existing records are deleted by installation.
-- Requires wamama-member-exit.sql already installed. Never disables table triggers.
-- Deletes live client data only. Earlier exports and separate technical backups are outside this action.
begin;
create schema if not exists wamama_delete_private;
revoke all on schema wamama_delete_private from public,anon,authenticated;
create table if not exists wamama_delete_private.operation_context(
 backend_pid integer not null,transaction_id bigint not null,business_id text not null,member_id text not null,
 primary key(backend_pid,transaction_id));
create table if not exists wamama_delete_private.deletion_receipts(
 request_id text primary key,business_id text not null,member_id text not null,actor_id text not null,
 deleted_at timestamptz not null default now(),row_counts jsonb not null,deleted_ids jsonb not null);
create index if not exists pb_client_deletion_delta_idx on wamama_delete_private.deletion_receipts(business_id,deleted_at,request_id);
alter table wamama_delete_private.operation_context enable row level security;
alter table wamama_delete_private.deletion_receipts enable row level security;
revoke all on wamama_delete_private.operation_context,wamama_delete_private.deletion_receipts from public,anon,authenticated;
-- No snapshots, names, contact details, reasons or transaction amounts in deletion receipts.
create or replace function wamama_delete_private.is_authorized_delete(p_row jsonb,p_table text)
returns boolean language sql stable security definer set search_path=pg_catalog,public,pg_temp as $$
 select exists(select 1 from wamama_delete_private.operation_context c
 where c.backend_pid=pg_backend_pid() and c.transaction_id=txid_current()
 and c.business_id=p_row->>'business_id'
 and ((p_table='pb_members' and c.member_id=p_row->>'id') or
 (p_table in ('pb_loans','pb_repayments','pb_savings','pb_excess_payments','pb_orders') and c.member_id=p_row->>'member_id')));
$$;
revoke all on function wamama_delete_private.is_authorized_delete(jsonb,text) from public,anon,authenticated;

create or replace function wamama_delete_private.check_balances(p_member_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare actor public.pb_staff%rowtype; member_row public.pb_members%rowtype;
 loan_checks jsonb; blockers jsonb:='[]'::jsonb; savings_balance numeric; deposits numeric; pending_count int; result jsonb;
begin
 select s.* into actor from public.pb_staff s where s.auth_user_id=auth.uid()
 and lower(coalesce(s.status::text,'active'))='active' limit 1;
 if not found or lower(actor.role::text) not in ('admin','ceo') then
 raise exception 'Only an active administrator or CEO can approve a client exit.'; end if;
 -- Lock before reading: an approval cannot race another financial write.

 select m.* into member_row from public.pb_members m where m.id::text=p_member_id and m.business_id::text=actor.business_id::text for update;
 if not found then raise exception 'Client not found in your business.'; end if;

 select coalesce(jsonb_agg(jsonb_build_object('loan_id',l.id,'asset_name',l.asset_name,'status',l.status,
 'total_payable',l.total_payable,'approved_paid',paid.amount,'remaining',greatest(0,coalesce(l.total_payable,0)-paid.amount),
 'blocks_exit',lower(coalesce(l.status::text,'')) not in ('cancelled','rejected','voided','removed','returned') and
 (l.total_payable is null or l.total_payable<0 or lower(coalesce(l.status::text,'')) not in ('active','completed') or paid.amount+0.005<l.total_payable))), '[]'::jsonb)
 into loan_checks from public.pb_loans l cross join lateral (
 select coalesce(sum(r.amount),0) amount from public.pb_repayments r where r.loan_id::text=l.id::text
 and r.business_id::text=l.business_id::text and r.member_id::text=member_row.id::text and r.voided_at is null
 and lower(coalesce(r.status::text,'approved'))='approved'
 and coalesce(r.meeting_date::date,(r.created_at at time zone 'Africa/Nairobi')::date)<=(now() at time zone 'Africa/Nairobi')::date
 ) paid where l.business_id::text=actor.business_id::text and l.member_id::text=member_row.id::text;
 if exists(select 1 from jsonb_array_elements(loan_checks) x where (x->>'blocks_exit')::boolean) then blockers:=blockers||jsonb_build_array('Settle every outstanding loan and resolve pending loans.'); end if;
 select coalesce(sum(s.amount),0) into savings_balance from public.pb_savings s
 where s.business_id::text=actor.business_id::text and s.member_id::text=member_row.id::text
 and to_jsonb(s)->>'voided_at' is null and lower(coalesce(s.status::text,'approved'))='approved';
 if abs(savings_balance)>=0.005 then blockers:=blockers||jsonb_build_array('Settle the savings balance through the normal refund or reconciliation process.'); end if;
 select coalesce(sum(greatest(0,e.excess_amount-coalesce(e.released_amount,0))),0) into deposits
 from public.pb_excess_payments e where e.business_id::text=actor.business_id::text and e.member_id::text=member_row.id::text and e.status='pending';
 if deposits>=0.005 then blockers:=blockers||jsonb_build_array('Resolve remaining loan and product deposits before exit.'); end if;
 select (select count(*) from public.pb_repayments r where r.business_id::text=actor.business_id::text and r.member_id::text=member_row.id::text and (r.status='pending' or (r.status='approved' and coalesce(r.meeting_date::date,(r.created_at at time zone 'Africa/Nairobi')::date)>(now() at time zone 'Africa/Nairobi')::date)) and r.voided_at is null)
 +(select count(*) from public.pb_savings s where s.business_id::text=actor.business_id::text and s.member_id::text=member_row.id::text and (s.status='pending' or (s.status='approved' and coalesce(s.meeting_date::date,(s.created_at at time zone 'Africa/Nairobi')::date)>(now() at time zone 'Africa/Nairobi')::date)) and to_jsonb(s)->>'voided_at' is null)
 +(select count(*) from public.pb_orders o where o.business_id::text=actor.business_id::text and o.member_id::text=member_row.id::text and lower(coalesce(o.status::text,'')) not in ('completed','cancelled','rejected','issued','delivered','fulfilled'))
 into pending_count;
 if pending_count>0 then blockers:=blockers||jsonb_build_array('Resolve pending or future-dated transactions and open orders before exit.'); end if;
 if lower(coalesce(member_row.status::text,'')) not in ('active','inactive') then blockers:=blockers||jsonb_build_array('Resolve the client registration status before exit.'); end if;
 result:=jsonb_build_object('eligible',jsonb_array_length(blockers)=0,'blockers',blockers,'loans',loan_checks,'savings_balance',savings_balance,'remaining_deposits',deposits,'pending_records',pending_count);
 return result;
end;$$;
revoke all on function wamama_delete_private.check_balances(text) from public,anon,authenticated;

create or replace function wamama_delete_private.collect_records(p_business_id text,p_member_id text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare result jsonb:='{}'; t text; rows jsonb; loan_ids text[]; order_ids text[]; payment_ids text[]; deposit_ids text[];
begin
 foreach t in array array['pb_members','pb_loans','pb_orders','pb_repayments','pb_savings','pb_excess_payments','pb_guarantors','pb_prepayment_releases','pb_preloan_deposit_applications','pb_early_loan_closure_allocations'] loop
 execute format('select coalesce(jsonb_agg(to_jsonb(x) order by x.id),''[]''::jsonb) from public.%I x where x.business_id::text=$1 and x.%I::text=$2',t,case when t='pb_members' then 'id' else 'member_id' end)
 into rows using p_business_id,p_member_id;
 result:=result||jsonb_build_object('public.'||t,rows);
 end loop;
 select coalesce(array_agg(x->>'id'),'{}') into loan_ids from jsonb_array_elements(result->'public.pb_loans') x;
 select coalesce(array_agg(x->>'id'),'{}') into order_ids from jsonb_array_elements(result->'public.pb_orders') x;
 select coalesce(array_agg(x->>'id'),'{}') into payment_ids from jsonb_array_elements(result->'public.pb_repayments') x;
 select coalesce(array_agg(x->>'id'),'{}') into deposit_ids from jsonb_array_elements(result->'public.pb_excess_payments') x;
 select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]') into rows from public.pb_member_match_resolutions x
 where x.business_id=p_business_id and (x.member_a=p_member_id or x.member_b=p_member_id);
 result:=result||jsonb_build_object('public.pb_member_match_resolutions',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by x.request_id),'[]') into rows from wamama_deposit_private.product_deposit_transfers x
 where x.business_id=p_business_id and (x.loan_id=any(loan_ids) or x.deposit_id=any(deposit_ids) or x.repayment_id=any(payment_ids));
 result:=result||jsonb_build_object('wamama_deposit_private.product_deposit_transfers',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by x.loan_id),'[]') into rows from wamama_returns_private.settlements x
 where x.business_id=p_business_id and x.loan_id=any(loan_ids);
 result:=result||jsonb_build_object('wamama_returns_private.settlements',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]') into rows from wamama_exit_private.exit_history x
 where x.business_id=p_business_id and x.member_id=p_member_id;
 result:=result||jsonb_build_object('wamama_exit_private.exit_history',rows);
 select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]') into rows from public.pb_audit_log x where x.business_id::text=p_business_id
 and exists(select 1 from jsonb_each(result) entity cross join lateral jsonb_array_elements(entity.value) item
 where entity.key='public.'||x.entity and item->>'id'=x.entity_id);
 result:=result||jsonb_build_object('public.pb_audit_log',rows);
 return result;
end;$$;
revoke all on function wamama_delete_private.collect_records(text,text) from public,anon,authenticated;

create or replace function wamama_delete_private.validate_links(p_business_id text,p_member_id text,p_records jsonb)
returns void language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare tab record; col record; entry record; row_data jsonb; link record; ids text[]; linked boolean;
 target_table text; condition text; relation record;
begin
 -- Refuse unreviewed CASCADE paths, including future schema additions.
 for relation in select sn.nspname source_schema,s.relname source_table from pg_constraint fk
 join pg_class s on s.oid=fk.conrelid join pg_namespace sn on sn.oid=s.relnamespace
 join pg_class target on target.oid=fk.confrelid join pg_namespace tn on tn.oid=target.relnamespace
 where fk.contype='f' and tn.nspname||'.'||target.relname in(select key from jsonb_each(p_records)) loop
 if not p_records ? (relation.source_schema||'.'||relation.source_table) then
 raise exception 'Deletion needs a dependency review for %.%. No records removed.',relation.source_schema,relation.source_table;end if;
 end loop;
 -- A selected row cannot point at an allocation, loan or receipt outside this client bundle.
 for entry in select * from jsonb_each(p_records) where key not in ('public.pb_audit_log','public.pb_member_match_resolutions','wamama_exit_private.exit_history','wamama_returns_private.settlements') loop
 for row_data in select value from jsonb_array_elements(entry.value) loop
 for link in select * from (values('loan_id','public.pb_loans'),('order_id','public.pb_orders'),('repayment_id','public.pb_repayments'),('original_repayment_id','public.pb_repayments'),('prepayment_id','public.pb_excess_payments'),('deposit_id','public.pb_excess_payments')) v(field,target) loop
 if nullif(row_data->>link.field,'') is not null and not exists(select 1 from jsonb_array_elements(p_records->link.target) x where x->>'id'=row_data->>link.field) then
 raise exception 'An inconsistent or shared reference in % (%) requires review. No records removed.',entry.key,link.field; end if;
 end loop;
 end loop;
 end loop;
 -- Also catch incoming UUID/text links without foreign keys. Legacy backup tables are separate technical backups.
 for tab in select c.oid,n.nspname schema_name,c.relname table_name from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where c.relkind in ('r','p') and ((n.nspname='public' and c.relname like 'pb_%' and c.relname not like '%backup%')
 or n.nspname in ('wamama_deposit_private','wamama_returns_private','wamama_exit_private')) loop
 for col in select a.attname from pg_attribute a where a.attrelid=tab.oid and a.attnum>0 and not a.attisdropped
 and a.attname in ('member_id','loan_id','order_id','repayment_id','original_repayment_id','prepayment_id','deposit_id') loop
 target_table:=case col.attname when 'member_id' then 'public.pb_members' when 'loan_id' then 'public.pb_loans' when 'order_id' then 'public.pb_orders' when 'repayment_id' then 'public.pb_repayments' when 'original_repayment_id' then 'public.pb_repayments' else 'public.pb_excess_payments' end;
 select coalesce(array_agg(x->>'id'),'{}') into ids from jsonb_array_elements(p_records->target_table) x;
 if cardinality(ids)=0 then continue;end if;
 -- Compare entire selected row, not a correlated member_id subquery or an unscoped cascade.
 execute format('select exists(select 1 from %I.%I x where x.%I::text=any($1) and not exists(select 1 from jsonb_array_elements($2) allowed where allowed=to_jsonb(x)))',tab.schema_name,tab.table_name,col.attname)
 into linked using ids,coalesce(p_records->(tab.schema_name||'.'||tab.table_name),'[]'::jsonb);
 if linked then raise exception 'Linked records outside this client bundle in %.% require review. No records removed.',tab.schema_name,tab.table_name;end if;
 end loop;
 end loop;
end;$$;
revoke all on function wamama_delete_private.validate_links(text,text,jsonb) from public,anon,authenticated;

-- Check the audited guard versions before inserting a narrow authorized-delete exception.
do $patch$ declare item record; def text; patched text;begin
 for item in select * from (values
 ('public.pb_protect_excess_source_repayment()','c0f391d3834893b4ce6775a05a2fc3b9'),
 ('public.pb_repayment_auto_close_loan_trigger()','f7a020e59c63cdf6f04bd5d851370620'),
 ('wamama_deposit_private.protect_transfer_repayment()','6fc4c1c9c26bbda85cb5acec3f540feb'),
 ('wamama_exit_private.protect_exited_financial_history()','3877759bbe71fc34156b69425da66663'),
 ('wamama_exit_private.protect_member_exit()','df4306757cc4100b79d8eb6230a50380')
 ) v(signature,expected_hash) loop
 select pg_get_functiondef(to_regprocedure(item.signature)) into def;
 if def is null then raise exception 'Missing required guard: %',item.signature;end if;
 if position('wamama_delete_private.is_authorized_delete' in def)>0 then continue;end if;
 if md5(def)<>item.expected_hash then raise exception 'Guard changed since review: %. Setup rolled back.',item.signature;end if;
 patched:=regexp_replace(def,'\mbegin\M',E'begin\n if tg_op=''DELETE'' and wamama_delete_private.is_authorized_delete(to_jsonb(old),tg_table_name) then return old;end if;','i');
 if patched=def then raise exception 'Could not extend guard: %',item.signature;end if;
 execute patched;
 end loop;
end;$patch$;

create or replace function public.pb_permanently_delete_exited_member(
 p_member_id text,p_delete boolean default false,p_confirmation text default null,
 p_expected_hash text default null,p_request_id text default null,p_export_confirmed boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare actor public.pb_staff%rowtype; member_row public.pb_members%rowtype; review jsonb; records jsonb;
 counts jsonb; fingerprint text; item record; removed_rows bigint; deleted_counts jsonb:='{}'; deleted_ids jsonb; prior record; tbl text;
begin
 select s.* into actor from public.pb_staff s where s.auth_user_id=auth.uid() and lower(coalesce(s.status::text,'active'))='active' limit 1;
 if not found or lower(coalesce(actor.role::text,'')) not in ('admin','ceo') then raise exception 'Only an active administrator or CEO can permanently delete an exited client.';end if;
 perform pg_advisory_xact_lock(hashtextextended('wamama-deposits:'||actor.business_id::text,0));
 if coalesce(p_delete,false) then
 if length(coalesce(p_request_id,''))<16 or p_confirmation is distinct from ('DELETE '||p_member_id) or not coalesce(p_export_confirmed,false) then raise exception 'Export confirmation and the exact deletion confirmation are required.';end if;
 select * into prior from wamama_delete_private.deletion_receipts where request_id=p_request_id;
 if found then
 if prior.business_id<>actor.business_id::text or prior.member_id<>p_member_id or prior.actor_id<>actor.id::text then raise exception 'Deletion reference is already used for another operation.';end if;
 return jsonb_build_object('deleted',true,'already_deleted',true,'row_counts',prior.row_counts);end if;
 end if;
 -- All relevant writes are serialized before preview or deletion. These are short transaction-scoped locks.
 lock table public.pb_loans,public.pb_repayments,public.pb_savings,public.pb_excess_payments,public.pb_orders in share row exclusive mode;
 lock table public.pb_guarantors,public.pb_prepayment_releases,public.pb_preloan_deposit_applications,public.pb_early_loan_closure_allocations,public.pb_member_match_resolutions,public.pb_audit_log,
 wamama_deposit_private.product_deposit_transfers,wamama_returns_private.settlements,wamama_exit_private.exit_history in share row exclusive mode;
 select m.* into member_row from public.pb_members m where m.id::text=p_member_id and m.business_id::text=actor.business_id::text for update;
 if not found then raise exception 'Client not found in your business.';end if;
 if member_row.status is distinct from 'inactive' or member_row.exited_at is null then raise exception 'Approve the formal client exit before permanent deletion.';end if;
 review:=wamama_delete_private.check_balances(p_member_id);
 if exists(select 1 from jsonb_array_elements(review->'loans') l where lower(coalesce(l->>'status','')) not in ('cancelled','rejected','voided','removed','returned')
 and (l->>'approved_paid')::numeric>(l->>'total_payable')::numeric+0.005) then
 review:=review||jsonb_build_object('eligible',false,'blockers',coalesce(review->'blockers','[]'::jsonb)||jsonb_build_array('Resolve payments above the loan total before permanently deleting client history.'));
 end if;
 if not coalesce((review->>'eligible')::boolean,false) then
 return review||jsonb_build_object('deleted',false,'eligible',false);end if;
 records:=wamama_delete_private.collect_records(actor.business_id::text,p_member_id);
 perform wamama_delete_private.validate_links(actor.business_id::text,p_member_id,records);
 select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(records);
 fingerprint:=md5(records::text);
 if not coalesce(p_delete,false) then return jsonb_build_object('eligible',true,'member_id',p_member_id,'client_name',member_row.full_name,
 'row_counts',counts,'snapshot_hash',fingerprint,'export_data',records,'checked_at',now());end if;
 if p_expected_hash is distinct from fingerprint then raise exception 'Records changed since the preview. Nothing was deleted. Reload the deletion review and export the current records.';end if;
 insert into wamama_delete_private.operation_context(backend_pid,transaction_id,business_id,member_id)
 values(pg_backend_pid(),txid_current(),actor.business_id::text,p_member_id);
 -- Child-first ordering; safeguards stay enabled for all other clients and all updates/inserts.
 foreach tbl in array array['public.pb_audit_log','public.pb_member_match_resolutions','public.pb_early_loan_closure_allocations',
 'public.pb_preloan_deposit_applications','public.pb_prepayment_releases','wamama_deposit_private.product_deposit_transfers',
 'wamama_returns_private.settlements','public.pb_repayments','public.pb_savings','public.pb_excess_payments','public.pb_loans',
 'public.pb_orders','public.pb_guarantors','wamama_exit_private.exit_history','public.pb_members'] loop
 execute format('delete from %I.%I x using jsonb_array_elements($1) selected where to_jsonb(x)=selected',split_part(tbl,'.',1),split_part(tbl,'.',2)) using records->tbl;
 get diagnostics removed_rows=row_count;
 if removed_rows<>jsonb_array_length(records->tbl) then raise exception 'Client records changed during deletion. The complete operation was rolled back.';end if;
 deleted_counts:=deleted_counts||jsonb_build_object(tbl,removed_rows);
 end loop;
 select jsonb_object_agg(key,(select coalesce(jsonb_agg(x->>'id'),'[]') from jsonb_array_elements(value) x where x ? 'id')) into deleted_ids from jsonb_each(records) where key like 'public.%';
 insert into wamama_delete_private.deletion_receipts(request_id,business_id,member_id,actor_id,deleted_at,row_counts,deleted_ids)
 values(p_request_id,actor.business_id::text,p_member_id,actor.id::text,clock_timestamp(),deleted_counts,deleted_ids);
 delete from wamama_delete_private.operation_context where backend_pid=pg_backend_pid() and transaction_id=txid_current();
 return jsonb_build_object('deleted',true,'already_deleted',false,'row_counts',deleted_counts);
end;$$;
revoke all on function public.pb_permanently_delete_exited_member(text,boolean,text,text,text,boolean) from public,anon;
grant execute on function public.pb_permanently_delete_exited_member(text,boolean,text,text,text,boolean) to authenticated;

-- Small deletion-ID feed removes erased rows from other devices without downloading entire ledgers.
create or replace function public.pb_member_deletion_feed(p_since timestamptz default null,
 p_after_time timestamptz default null,p_after_request text default null,p_until timestamptz default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare actor public.pb_staff%rowtype; until_time timestamptz; result jsonb;
begin
 select s.* into actor from public.pb_staff s where s.auth_user_id=auth.uid() and lower(coalesce(s.status::text,'active'))='active' limit 1;
 if not found then raise exception 'An active staff session is required.';end if;
 until_time:=least(coalesce(p_until,clock_timestamp()),clock_timestamp());
 with selected as (
 select r.request_id,r.deleted_at,r.deleted_ids from wamama_delete_private.deletion_receipts r
 where r.business_id=actor.business_id::text and (p_since is null or r.deleted_at>=p_since) and r.deleted_at<=until_time
 and (p_after_time is null or (r.deleted_at,r.request_id)>(p_after_time,coalesce(p_after_request,'')))
 order by r.deleted_at,r.request_id limit 101
 ), page as(select * from selected order by deleted_at,request_id limit 100)
 select jsonb_build_object('checked_at',until_time,'has_more',(select count(*)>100 from selected),
 'rows',coalesce((select jsonb_agg(to_jsonb(p) order by p.deleted_at,p.request_id) from page p),'[]'::jsonb)) into result;
 return result;
end;$$;
revoke all on function public.pb_member_deletion_feed(timestamptz,timestamptz,text,timestamptz) from public,anon;
grant execute on function public.pb_member_deletion_feed(timestamptz,timestamptz,text,timestamptz) to authenticated;

commit;
select 'Admin permanent deletion installed; no client records deleted during setup' result,true permanent_deletion_ready,
 has_function_privilege('authenticated','public.pb_permanently_delete_exited_member(text,boolean,text,text,text,boolean)','execute') signed_in_execution_allowed,
 has_function_privilege('anon','public.pb_permanently_delete_exited_member(text,boolean,text,text,text,boolean)','execute') signed_out_execution_allowed;
