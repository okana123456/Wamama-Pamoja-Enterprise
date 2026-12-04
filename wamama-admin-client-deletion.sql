-- Admin-directed deletion: setup deletes NOTHING. The admin decides which client to delete.
-- One confirmation; balances and active loans are disclosed, not eligibility gates.
-- Live client history is erased and historical totals may change. Does not execute cash refunds.
-- Existing technical backups/exports and minimal deletion receipts are outside this operation.
-- Reuses scoped child-first deletion guards; no trigger disabling, role impersonation or API widening.
begin;
create or replace function wamama_delete_private.validate_admin_delete_links(p_business_id text,p_member_id text,p_records jsonb)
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
 -- Deleting this client's loan leaves an external/missing order untouched.
 if entry.key='public.pb_loans' and link.field='order_id' then continue;end if;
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
revoke all on function wamama_delete_private.validate_admin_delete_links(text,text,jsonb) from public,anon,authenticated;
create or replace function public.pb_admin_delete_client(
 p_member_id text,p_delete boolean default false,p_confirm boolean default false,
 p_expected_hash text default null,p_request_id text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare actor public.pb_staff%rowtype; member_row public.pb_members%rowtype; review jsonb; records jsonb;
 counts jsonb; fingerprint text; item record; removed_rows bigint; deleted_counts jsonb:='{}'; deleted_ids jsonb; prior record; tbl text;
begin
 select s.* into actor from public.pb_staff s where s.auth_user_id=auth.uid() and lower(coalesce(s.status::text,'active'))='active' limit 1;
 if not found or lower(coalesce(actor.role::text,'')) not in ('admin','ceo') then raise exception 'Only an active administrator or CEO can delete a client.';end if;
 perform pg_advisory_xact_lock(hashtextextended('wamama-deposits:'||actor.business_id::text,0));
 if coalesce(p_delete,false) then
 if length(coalesce(p_request_id,''))<16 or p_confirm is distinct from true then raise exception 'Confirm permanent deletion of this client.';end if;
 select * into prior from wamama_delete_private.deletion_receipts where request_id=p_request_id;
 if found then
 if prior.business_id<>actor.business_id::text or prior.member_id<>p_member_id or prior.actor_id<>actor.id::text then raise exception 'Deletion reference is already used for another operation.';end if;
 return jsonb_build_object('deleted',true,'already_deleted',true,'row_counts',prior.row_counts,'deleted_ids',prior.deleted_ids);end if;
 end if;
 -- All relevant writes are serialized before preview or deletion. These are short transaction-scoped locks.
 lock table public.pb_loans,public.pb_repayments,public.pb_savings,public.pb_excess_payments,public.pb_orders in share row exclusive mode;
 lock table public.pb_guarantors,public.pb_prepayment_releases,public.pb_preloan_deposit_applications,public.pb_early_loan_closure_allocations,public.pb_member_match_resolutions,public.pb_audit_log,
 wamama_deposit_private.product_deposit_transfers,wamama_returns_private.settlements,wamama_exit_private.exit_history in share row exclusive mode;
 select m.* into member_row from public.pb_members m where m.id::text=p_member_id and m.business_id::text=actor.business_id::text for update;
 if not found then raise exception 'Client not found in your business.';end if;
 -- Management explicitly authorizes removal regardless of status, savings, deposits or loan balances.
 review:=wamama_delete_private.check_balances(p_member_id);
 records:=wamama_delete_private.collect_records(actor.business_id::text,p_member_id);
 perform wamama_delete_private.validate_admin_delete_links(actor.business_id::text,p_member_id,records);
 select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(records);
 fingerprint:=md5(records::text);
 select jsonb_object_agg(key,(select coalesce(jsonb_agg(x->>'id'),'[]') from jsonb_array_elements(value) x where x ? 'id')) into deleted_ids from jsonb_each(records) where key like 'public.%';
 if not coalesce(p_delete,false) then return jsonb_build_object('eligible',true,'member_id',p_member_id,'client_name',member_row.full_name,
 'row_counts',counts,'snapshot_hash',fingerprint,'deleted_ids',deleted_ids,
 'savings_balance',review->'savings_balance','remaining_deposits',review->'remaining_deposits',
 'outstanding_loans',(select coalesce(sum((x->>'remaining')::numeric),0) from jsonb_array_elements(review->'loans') x where lower(coalesce(x->>'status','')) not in ('cancelled','rejected','voided','removed','returned')),
 'pending_records',review->'pending_records','checked_at',now());end if;
 if p_expected_hash is distinct from fingerprint then raise exception 'Records changed since the preview. Nothing was deleted. Reopen the delete confirmation to review the current balances.';end if;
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
 return jsonb_build_object('deleted',true,'already_deleted',false,'row_counts',deleted_counts,'deleted_ids',deleted_ids);
end;$$;
revoke all on function public.pb_admin_delete_client(text,boolean,boolean,text,text) from public,anon,authenticated;
grant execute on function public.pb_admin_delete_client(text,boolean,boolean,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
select 'Admin-directed client deletion installed; no clients deleted during setup' result;
