-- Client-level deposit review and explicit reconciliation. Setup changes no business balances.
-- Admin/CEO or existing can_manage_excess_payments permission. No new supervisor privileges.
begin;
create schema if not exists wamama_reconciliation_private;
revoke all on schema wamama_reconciliation_private from public,anon,authenticated;
create table if not exists wamama_reconciliation_private.operations(
 request_id text primary key,business_id text not null,member_id text not null,deposit_id text not null,
 actor_id text not null,action text not null,amount numeric(14,2) not null,reference text not null,note text not null,
 savings_id text,created_at timestamptz not null default now(),result jsonb not null);
alter table wamama_reconciliation_private.operations enable row level security;
revoke all on wamama_reconciliation_private.operations from public,anon,authenticated;
create index if not exists reconciliation_operations_deposit_idx on wamama_reconciliation_private.operations(business_id,deposit_id);
create index if not exists reconciliation_deposit_member_idx on public.pb_excess_payments(business_id,member_id);
create or replace function wamama_reconciliation_private.actor()
returns public.pb_staff language plpgsql stable security definer set search_path=pg_catalog,public,pg_temp as $$
declare a public.pb_staff%rowtype;
begin
 select s.* into a from public.pb_staff s where s.auth_user_id=auth.uid() and lower(coalesce(s.status,'active'))='active' limit 1;
 if not found then raise exception 'An active staff login is required.';end if;
 if lower(coalesce(a.role,'')) not in ('admin','ceo') and not exists(select 1 from public.pb_permissions p where p.staff_id::text=a.id::text and coalesce(p.can_manage_excess_payments,false)) then
 raise exception 'Deposit reconciliation requires administrator or existing deposit-management permission.';end if;
 return a;
end;$$;
create or replace function wamama_reconciliation_private.loan_review(p_biz text,p_member text)
returns jsonb language sql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
 with paid as(select r.loan_id::text loan_id,sum(r.amount) amount from public.pb_repayments r
 where r.business_id::text=p_biz and r.member_id::text=p_member and r.voided_at is null and lower(coalesce(r.status,'approved'))='approved'
 and coalesce(r.meeting_date,(r.created_at at time zone 'Africa/Nairobi')::date)<=(now() at time zone 'Africa/Nairobi')::date group by r.loan_id::text),
 loans as(select l.*,coalesce(p.amount,0) paid,greatest(0,coalesce(l.total_payable,0)-coalesce(p.amount,0)) remaining,
 greatest(0,least(l.total_payable,greatest(0,floor(((now() at time zone 'Africa/Nairobi')::date-l.start_date::date)/7.0)+1)*coalesce(l.weekly_installment,0))-coalesce(p.amount,0)) due
 from public.pb_loans l left join paid p on p.loan_id=l.id::text where l.business_id::text=p_biz and l.member_id::text=p_member
 and lower(coalesce(l.status,'')) not in ('cancelled','rejected','voided','removed','returned'))
 select jsonb_build_object('outstanding',coalesce(sum(round(remaining,2)),0),'due',coalesce(sum(round(due,2)),0),
 'overpaid',coalesce(sum(round(greatest(0,paid-coalesce(total_payable,0)),2)),0),'unresolved_loans',count(*) filter(where status not in ('active','completed') or total_payable is null or total_payable<0),
 'loans',coalesce(jsonb_agg(jsonb_build_object('id',id,'asset_name',asset_name,'status',status,'paid',paid,'total_payable',total_payable,'remaining',round(remaining,2),'overpaid',round(greatest(0,paid-coalesce(total_payable,0)),2),'due',round(due,2)) order by start_date),'[]'::jsonb)) from loans
$$;
create or replace function wamama_reconciliation_private.deposit_check(p_dep public.pb_excess_payments)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
declare r public.pb_repayments%rowtype;issues jsonb:='[]';allocated numeric;possible_repeat bool:=false;remaining numeric;
begin
 remaining:=greatest(0,p_dep.excess_amount-coalesce(p_dep.released_amount,0));
 if coalesce(p_dep.original_payment_amount,0)+0.005<p_dep.excess_amount+coalesce(p_dep.amount_applied_to_loan,0) then issues:=issues||jsonb_build_array('Deposit exceeds the recorded original receipt after the initial loan allocation.');end if;
 if p_dep.excess_amount<=0 or coalesce(p_dep.released_amount,0)<0 or coalesce(p_dep.released_amount,0)>p_dep.excess_amount then issues:=issues||jsonb_build_array('Deposit/released counters are inconsistent.');end if;
 if p_dep.payment_date is null or p_dep.payment_date>(now() at time zone 'Africa/Nairobi')::date then issues:=issues||jsonb_build_array('Receipt date is missing or in the future.');end if;
 if p_dep.original_repayment_id is not null then
 select x.* into r from public.pb_repayments x where x.id::text=p_dep.original_repayment_id::text and x.business_id::text=p_dep.business_id::text and x.member_id::text=p_dep.member_id::text;
 if not found or r.voided_at is not null or not (lower(coalesce(r.status,'approved'))='approved' or (r.status='rejected' and coalesce(r.edit_notes,'') like '%Full amount held in loan prepayment account until scheduled instalments become due.%' and coalesce(r.notes,'') not ilike '%Rejection reason:%'))
 or (p_dep.loan_id is not null and r.loan_id::text is distinct from p_dep.loan_id::text)
 or coalesce(r.notes,'') ~* '^(Scheduled prepayment release:|Auto-deducted)' then issues:=issues||jsonb_build_array('Original cash receipt is missing, voided, unapproved or internal.');end if;
 elsif p_dep.source<>'pre_loan_deposit' or coalesce(p_dep.original_payment_amount,0)+0.005<p_dep.excess_amount then
 issues:=issues||jsonb_build_array('No original cash receipt supports this deposit. Review credit/return history.');end if;
 select coalesce(sum(amount),0) into allocated from (
 select amount from public.pb_prepayment_releases where business_id::text=p_dep.business_id::text and prepayment_id::text=p_dep.id::text
 union all select amount from public.pb_preloan_deposit_applications where business_id::text=p_dep.business_id::text and deposit_id::text=p_dep.id::text
 union all select amount from public.pb_early_loan_closure_allocations where business_id::text=p_dep.business_id::text and prepayment_id::text=p_dep.id::text
 union all select amount from wamama_deposit_private.product_deposit_transfers where business_id::text=p_dep.business_id::text and deposit_id::text=p_dep.id::text
 union all select amount from wamama_reconciliation_private.operations where business_id=p_dep.business_id::text and deposit_id=p_dep.id::text
 ) movements;
 if abs(allocated-coalesce(p_dep.released_amount,0))>=0.005 then issues:=issues||jsonb_build_array('Released amount differs from recorded allocations; investigate before settlement.');end if;
 select exists(select 1 from public.pb_excess_payments e where e.id<>p_dep.id and e.business_id::text=p_dep.business_id::text and e.member_id::text=p_dep.member_id::text
 and e.loan_id is not distinct from p_dep.loan_id and e.payment_date=p_dep.payment_date and e.source=p_dep.source
 and e.original_payment_amount=p_dep.original_payment_amount and e.excess_amount=p_dep.excess_amount and e.status<>'refunded') into possible_repeat;
 return jsonb_build_object('issues',issues,'possible_repeat',possible_repeat,'remaining',case when p_dep.status='pending' then remaining else 0 end,'allocated',allocated);
end;$$;
create or replace function public.pb_client_deposit_accounts(p_search text default '',p_page int default 0)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,pg_temp as $$
declare a public.pb_staff%rowtype;result jsonb;
begin
 a:=wamama_reconciliation_private.actor();
 with balances as(select e.member_id::text member_id,count(*) records,
 sum(case when e.status='pending' then greatest(0,e.excess_amount-coalesce(e.released_amount,0)) else 0 end) available,
 sum(case when e.status='pending' and e.source='pre_loan_deposit' then greatest(0,e.excess_amount-coalesce(e.released_amount,0)) else 0 end) product,
 max(e.payment_date) last_receipt from public.pb_excess_payments e where e.business_id::text=a.business_id::text group by e.member_id::text),
 filtered as(select m.id,m.full_name,m.phone,m.national_id,m.status,g.name group_name,b.* from balances b
 join public.pb_members m on m.id::text=b.member_id and m.business_id::text=a.business_id::text
 left join public.pb_groups g on g.id::text=m.group_id::text and g.business_id::text=a.business_id::text
 where nullif(trim(p_search),'') is null or concat_ws(' ',m.full_name,m.phone,m.national_id,g.name) ilike '%'||trim(p_search)||'%'),
 page as(select * from filtered order by available desc,full_name,id limit 25 offset greatest(0,coalesce(p_page,0))*25)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(page) order by available desc,full_name,id) from page),'[]'::jsonb),
 'count',(select count(*) from filtered),'available',(select coalesce(sum(available),0) from filtered),'page',greatest(0,coalesce(p_page,0)),'checked_at',clock_timestamp()) into result;
 return result;
end;$$;
create or replace function public.pb_client_deposit_review(p_member_id text,p_page int default 0)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,pg_temp as $$
declare a public.pb_staff%rowtype;m public.pb_members%rowtype;loans jsonb;rows jsonb;balance numeric;available numeric;product numeric;scheduled numeric;total int;
begin
 a:=wamama_reconciliation_private.actor();
 select x.* into m from public.pb_members x where x.id::text=p_member_id and x.business_id::text=a.business_id::text;
 if not found then raise exception 'Client not found in this business.';end if;
 loans:=wamama_reconciliation_private.loan_review(a.business_id::text,p_member_id);
 select coalesce(sum(amount),0) into balance from public.pb_savings s where s.member_id::text=p_member_id and s.business_id::text=a.business_id::text and lower(coalesce(s.status,'approved'))='approved' and to_jsonb(s)->>'voided_at' is null;
 select count(*),coalesce(sum(case when status='pending' then greatest(0,excess_amount-coalesce(released_amount,0)) else 0 end),0),
 coalesce(sum(case when status='pending' and source='pre_loan_deposit' then greatest(0,excess_amount-coalesce(released_amount,0)) else 0 end),0),
 coalesce(sum(case when status='pending' and source in ('scheduled_prepayment','repayment') then greatest(0,excess_amount-coalesce(released_amount,0)) else 0 end),0)
 into total,available,product,scheduled from public.pb_excess_payments e where e.member_id::text=p_member_id and e.business_id::text=a.business_id::text;
 select coalesce(jsonb_agg(to_jsonb(v) order by v.sort_pending desc,v.payment_date desc,v.id),'[]') into rows from (
 select e.*,e.status='pending' sort_pending,wamama_reconciliation_private.deposit_check(e) reconciliation,
 (select jsonb_build_object('recorded_by',s.full_name,'status',r.status,'created_at',r.created_at,'notes',r.notes,'edit_notes',r.edit_notes)
 from public.pb_repayments r left join public.pb_staff s on s.id::text=r.recorded_by::text and s.business_id::text=r.business_id::text
 where r.id::text=e.original_repayment_id::text and r.business_id::text=e.business_id::text and r.member_id::text=e.member_id::text limit 1) source_receipt
 from public.pb_excess_payments e where e.member_id::text=p_member_id and e.business_id::text=a.business_id::text
 order by (e.status='pending') desc,e.payment_date desc,e.id limit 25 offset greatest(0,coalesce(p_page,0))*25) v;
 return jsonb_build_object('member',jsonb_build_object('id',m.id,'full_name',m.full_name,'status',m.status),'savings',balance,'available',available,
 'product',product,'loan_deposits',scheduled,'potential_excess',greatest(0,scheduled-(loans->>'outstanding')::numeric),
 'loan_review',loans,'deposits',rows,'count',total,'page',greatest(0,coalesce(p_page,0)),'checked_at',clock_timestamp());
end;$$;
create or replace function public.pb_reconcile_client_deposit(p_deposit_id text,p_action text,p_amount numeric,p_expected_remaining numeric,p_reference text,p_note text,p_request_id text,p_verified boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare a public.pb_staff%rowtype;e public.pb_excess_payments%rowtype;m public.pb_members%rowtype;prior wamama_reconciliation_private.operations%rowtype;
 check_row jsonb;loans jsonb;remaining numeric;pool numeric;saving_id text;result jsonb;today date:=(now() at time zone 'Africa/Nairobi')::date;
begin
 a:=wamama_reconciliation_private.actor();
 if p_request_id is null or length(p_request_id)<16 or nullif(trim(p_reference),'') is null or nullif(trim(p_note),'') is null or p_verified is distinct from true then
 raise exception 'Confirm the receipt review and enter an authorization/reference and reason.';end if;
 if p_action not in ('savings','refund') or p_action is null or p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then raise exception 'Select savings/refund and a positive amount with at most two decimals.';end if;
 perform pg_advisory_xact_lock(hashtextextended('wamama-deposits:'||a.business_id::text,0));
 select * into prior from wamama_reconciliation_private.operations where request_id=p_request_id;
 if found then
 if prior.business_id<>a.business_id::text or prior.actor_id<>a.id::text or prior.deposit_id<>p_deposit_id or prior.action<>p_action or prior.amount<>p_amount or prior.reference<>trim(p_reference) or prior.note<>trim(p_note) then raise exception 'Request reference already used for different instructions.';end if;
 return prior.result||jsonb_build_object('already_applied',true);end if;
 -- Same order as allocator/exit flows. Locks prevent a release, approval or deletion racing this calculation.
 lock table public.pb_loans,public.pb_repayments,public.pb_savings,public.pb_excess_payments,public.pb_orders in share row exclusive mode;
 select x.* into e from public.pb_excess_payments x where x.id::text=p_deposit_id and x.business_id::text=a.business_id::text for update;
 if not found or e.status<>'pending' then raise exception 'Available deposit not found in this business.';end if;
 select x.* into m from public.pb_members x where x.id::text=e.member_id::text and x.business_id::text=a.business_id::text for update;
 if not found or to_jsonb(m)->>'exited_at' is not null then raise exception 'Client missing or formally exited; review the exit settlement.';end if;
 check_row:=wamama_reconciliation_private.deposit_check(e);
 if jsonb_array_length(check_row->'issues')>0 then raise exception 'Deposit needs correction before settlement: %',check_row->'issues';end if;
 remaining:=(check_row->>'remaining')::numeric;
 if p_expected_remaining is null or abs(remaining-p_expected_remaining)>=0.005 then raise exception 'Available balance changed. Refresh and review again.';end if;
 if p_amount>remaining then raise exception 'Amount exceeds the remaining deposit (%).',remaining;end if;
 loans:=wamama_reconciliation_private.loan_review(a.business_id::text,m.id::text);
 if (loans->>'unresolved_loans')::int>0 or exists(select 1 from public.pb_repayments r where r.business_id::text=a.business_id::text and r.member_id::text=m.id::text and r.voided_at is null and (r.status='pending' or (r.status='approved' and coalesce(r.meeting_date,(r.created_at at time zone 'Africa/Nairobi')::date)>today))) then raise exception 'Resolve pending loans/payments or future-dated receipts before reconciling.';end if;
 if e.source in ('scheduled_prepayment','repayment') then
 select coalesce(sum(greatest(0,x.excess_amount-coalesce(x.released_amount,0))),0) into pool from public.pb_excess_payments x
 where x.business_id::text=a.business_id::text and x.member_id::text=m.id::text and x.status='pending' and x.source in ('scheduled_prepayment','repayment') and x.payment_date<=today
 and jsonb_array_length(wamama_reconciliation_private.deposit_check(x)->'issues')=0
 and (x.id=e.id or not (wamama_reconciliation_private.deposit_check(x)->>'possible_repeat')::boolean);
 if p_amount>greatest(0,pool-(loans->>'outstanding')::numeric) then raise exception 'This amount is reserved for outstanding loans. Only surplus after covering all loans may be settled.';end if;
 elsif e.source<>'pre_loan_deposit' then raise exception 'Unknown deposit source requires review.';end if;
 if p_action='savings' then
 insert into public.pb_savings(business_id,member_id,group_id,meeting_date,amount,recorded_by,notes,status)
 values(m.business_id,m.id,m.group_id,today,p_amount,a.id,'Internal transfer from loan/product deposit '||e.id::text||'; reconciliation '||p_request_id||'; '||trim(p_note),'approved') returning id::text into saving_id;
 end if;
 update public.pb_excess_payments set released_amount=coalesce(released_amount,0)+p_amount,
 status=case when remaining-p_amount<0.005 then case when p_action='savings' then 'transferred_to_savings' else 'refunded' end else 'pending' end,
 resolution_reference=trim(p_reference),resolved_by=a.id::text,resolved_at=case when remaining-p_amount<0.005 then now() else resolved_at end,
 notes=concat_ws(' | ',notes,'Reconciliation '||p_request_id||': '||p_action||' KES '||p_amount||'; '||trim(p_note)),updated_at=now() where id=e.id;
 result:=jsonb_build_object('deposit_id',e.id,'member_id',m.id,'amount',p_amount,'remaining',remaining-p_amount,'action',p_action,'savings_id',saving_id,'already_applied',false);
 insert into wamama_reconciliation_private.operations(request_id,business_id,member_id,deposit_id,actor_id,action,amount,reference,note,savings_id,result)
 values(p_request_id,a.business_id::text,m.id::text,e.id::text,a.id::text,p_action,p_amount,trim(p_reference),trim(p_note),saving_id,result);
 return result;
end;$$;
-- A reconciled savings credit cannot later be edited/deleted as an ordinary cash entry.
create or replace function wamama_reconciliation_private.protect_savings_credit()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
 if exists(select 1 from wamama_reconciliation_private.operations o where o.savings_id=old.id::text and o.business_id=old.business_id::text) then
  if tg_op='DELETE' and to_regclass('wamama_delete_private.operation_context') is not null then
   if exists(select 1 from wamama_delete_private.operation_context c where c.backend_pid=pg_backend_pid() and c.transaction_id=txid_current()
   and c.business_id=old.business_id::text and c.member_id=old.member_id::text) then return old;end if;
  end if;
  if tg_op='DELETE' then raise exception 'This savings credit came from a reconciled deposit and cannot be deleted as a cash entry.';end if;
  if (to_jsonb(new)-'updated_at') is distinct from (to_jsonb(old)-'updated_at') then raise exception 'This savings credit came from a reconciled deposit and cannot be edited as a cash entry.';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;
revoke all on function wamama_reconciliation_private.protect_savings_credit() from public,anon,authenticated;
drop trigger if exists pb_protect_reconciled_deposit_savings on public.pb_savings;
create trigger pb_protect_reconciled_deposit_savings before update or delete on public.pb_savings
 for each row execute function wamama_reconciliation_private.protect_savings_credit();
-- Harden legacy full-balance entry points to use the same remaining-balance and reservation checks.
create or replace function public.pb_resolve_excess_to_savings(p_excess_id uuid,p_note text default null)
returns void language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare a public.pb_staff%rowtype;remaining numeric;
begin
 a:=wamama_reconciliation_private.actor();select excess_amount-coalesce(released_amount,0) into remaining from public.pb_excess_payments where id=p_excess_id and business_id::text=a.business_id::text and status='pending';
 perform public.pb_reconcile_client_deposit(p_excess_id::text,'savings',remaining,remaining,p_note,p_note,gen_random_uuid()::text,true);
end;$$;
create or replace function public.pb_resolve_excess_as_refund(p_excess_id uuid,p_reference text,p_note text default null)
returns void language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare a public.pb_staff%rowtype;remaining numeric;
begin
 a:=wamama_reconciliation_private.actor();select excess_amount-coalesce(released_amount,0) into remaining from public.pb_excess_payments where id=p_excess_id and business_id::text=a.business_id::text and status='pending';
 perform public.pb_reconcile_client_deposit(p_excess_id::text,'refund',remaining,remaining,p_reference,p_note,gen_random_uuid()::text,true);
end;$$;
revoke all on function wamama_reconciliation_private.actor(),wamama_reconciliation_private.loan_review(text,text),wamama_reconciliation_private.deposit_check(public.pb_excess_payments) from public,anon,authenticated;
revoke all on function public.pb_client_deposit_accounts(text,int),public.pb_client_deposit_review(text,int),public.pb_reconcile_client_deposit(text,text,numeric,numeric,text,text,text,boolean),public.pb_resolve_excess_to_savings(uuid,text),public.pb_resolve_excess_as_refund(uuid,text,text) from public,anon,authenticated;
grant execute on function public.pb_client_deposit_accounts(text,int),public.pb_client_deposit_review(text,int),public.pb_reconcile_client_deposit(text,text,numeric,numeric,text,text,text,boolean),public.pb_resolve_excess_to_savings(uuid,text),public.pb_resolve_excess_as_refund(uuid,text,text) to authenticated;

-- Internal savings credits affect the balance, but must not count as fresh savings mobilized.
-- Preserve the installed reporting definition and change only the known savings-row predicate.
create table if not exists wamama_reconciliation_private.reporting_definition_backup(function_name text primary key,definition text not null,saved_at timestamptz not null default now());
alter table wamama_reconciliation_private.reporting_definition_backup enable row level security;
revoke all on wamama_reconciliation_private.reporting_definition_backup from public,anon,authenticated;
do $$ declare fn regprocedure:=to_regprocedure('public.pb_officer_book_activity(date,date)');definition text;needle text:='where to_jsonb(s)->>''voided_at'' is null';
begin
 if fn is not null then
 definition:=pg_get_functiondef(fn);
 if position('Internal transfer from loan/product deposit ' in definition)=0 then
 if position(needle in definition)>0 then
 insert into wamama_reconciliation_private.reporting_definition_backup(function_name,definition) values('public.pb_officer_book_activity(date,date)',definition) on conflict do nothing;
 execute replace(definition,needle,needle||E'\n and coalesce(to_jsonb(s)->>''notes'','''') not like ''Internal transfer from loan/product deposit %''');
 else raise warning 'Officer book savings predicate differs from the expected definition; review it before using savings-mobilized figures.';end if;
 end if;
 end if;
end;$$;

-- Verified group forms belong to the group, so deleting one exited client preserves the form.
-- Extend only the exact reviewed outgoing-order check; incoming/shared allocations still block.
do $patch$ declare fn regprocedure:=to_regprocedure('wamama_delete_private.validate_links(text,text,jsonb)');definition text;
needle text:='raise exception ''An inconsistent or shared reference in % (%) requires review. No records removed.'',entry.key,link.field;';
exception_check text:=$check$
-- Verified shared Sold Items form: preserve the parent outside this client's deletion bundle.
if entry.key='public.pb_loans' and link.field='order_id' and row_data->>'member_id'=p_member_id
 and row_data->>'business_id'=p_business_id and exists(select 1 from public.pb_orders o
 where o.id::text=row_data->>'order_id' and o.business_id::text=p_business_id and o.member_id is null
 and wamama_order_private.link_kind(row_data,to_jsonb(o))='VALID_SHARED_SOLD_FORM') then continue;end if;
$check$;
begin
 if fn is not null and to_regprocedure('wamama_order_private.link_kind(jsonb,jsonb)') is not null then
 definition:=pg_get_functiondef(fn);
 if position('Verified shared Sold Items form' in definition)=0 then
 if position(needle in definition)>0 then
 insert into wamama_reconciliation_private.reporting_definition_backup(function_name,definition) values('wamama_delete_private.validate_links(text,text,jsonb)',definition) on conflict do nothing;
 execute replace(definition,needle,exception_check||needle);
 else raise warning 'Permanent deletion dependency check differs from the reviewed definition; shared forms remain protected for manual review.';end if;
 end if;
 end if;
end;$patch$;
notify pgrst,'reload schema';
commit;
select 'Client deposit review and reconciliation installed; no financial rows changed during setup' result;
