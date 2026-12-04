-- Reviewed loan schedule/pricing corrections. Setup does not change existing loans.
begin;
create schema if not exists wamama_restructure_private;
revoke all on schema wamama_restructure_private from public,anon,authenticated;
create table if not exists wamama_restructure_private.changes(
 request_id text primary key,business_id text not null,loan_id text not null,actor_id text not null,
 instructions jsonb not null,loan_before jsonb not null,result jsonb not null,created_at timestamptz not null default now());
alter table wamama_restructure_private.changes enable row level security;
revoke all on wamama_restructure_private.changes from public,anon,authenticated;
create or replace function public.pb_restructure_loan(
 p_loan_id text,p_method text default null,p_weekly numeric default null,p_weeks integer default null,
 p_start_date date default null,p_reason text default null,p_expected_hash text default null,
 p_request_id text default null,p_apply boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare actor public.pb_staff%rowtype;l public.pb_loans%rowtype;saved public.pb_loans%rowtype;
 prior wamama_restructure_private.changes%rowtype;can_price boolean;ledger jsonb;paid numeric;monthly numeric;principal numeric;fees numeric;
 total numeric;weekly numeric;weeks integer;interest numeric;fingerprint text;instructions jsonb;result jsonb;n integer;last_payment numeric;
begin
 select * into actor from public.pb_staff s where s.auth_user_id=auth.uid() and lower(coalesce(s.status,'active'))='active' limit 1;
 if not found then raise exception 'An active staff login is required.';end if;
 can_price:=lower(coalesce(actor.role,'')) in ('admin','ceo','branch_manager');
 if not can_price and lower(coalesce(actor.role,''))<>'supervisor' and not exists(select 1 from public.pb_permissions p where p.staff_id::text=actor.id::text and coalesce(p.can_approve_orders,false)) then raise exception 'Loan approval permission is required.';end if;
 if coalesce(p_apply,false) then
 if nullif(trim(p_reason),'') is null or length(trim(p_reason))<5 or length(coalesce(p_request_id,''))<16 then raise exception 'Enter a correction reason and a valid request reference.';end if;
 end if;
 instructions:=jsonb_build_object('method',p_method,'weekly',p_weekly,'weeks',p_weeks,'start',p_start_date,'reason',trim(p_reason));
 perform pg_advisory_xact_lock(hashtextextended('wamama-deposits:'||actor.business_id::text,0));
 if coalesce(p_apply,false) then
 select * into prior from wamama_restructure_private.changes where request_id=p_request_id;
 if found then
 if prior.business_id<>actor.business_id::text or prior.actor_id<>actor.id::text or prior.loan_id<>p_loan_id or prior.instructions is distinct from instructions then raise exception 'Request reference was used for different correction instructions.';end if;
 return prior.result||jsonb_build_object('already_applied',true);end if;
 end if;
 lock table public.pb_loans,public.pb_repayments in share row exclusive mode;
 select * into l from public.pb_loans x where x.id::text=p_loan_id and x.business_id::text=actor.business_id::text for update;
 if not found then raise exception 'Loan not found in your business.';end if;
 if l.status<>'active' then raise exception 'Only an active loan can be restructured.';end if;
 if not exists(select 1 from public.pb_members m where m.id::text=l.member_id::text and m.business_id::text=l.business_id::text and to_jsonb(m)->>'exited_at' is null) then raise exception 'Client missing or formally exited; review the account first.';end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'),coalesce(sum(r.amount) filter(where r.voided_at is null and lower(coalesce(r.status,'approved'))='approved'
 and coalesce(r.meeting_date,(r.created_at at time zone 'Africa/Nairobi')::date)<=(now() at time zone 'Africa/Nairobi')::date),0)
 into ledger,paid from public.pb_repayments r where r.loan_id::text=l.id::text and r.member_id::text=l.member_id::text and r.business_id::text=l.business_id::text;
 select coalesce(monthly_interest_rate,2) into monthly from public.pb_settings where id='biz_'||actor.business_id::text;
 monthly:=coalesce(monthly,2);
 if monthly<0 or monthly>100 then raise exception 'Monthly interest setting requires review.';end if;
 fingerprint:=md5(jsonb_build_object('loan',to_jsonb(l),'repayments',ledger,'monthly_rate',monthly)::text);
 if p_method is null and not coalesce(p_apply,false) then return jsonb_build_object('loan',to_jsonb(l),'paid',round(paid,2),'monthly_rate',monthly,'can_reprice',can_price,'snapshot_hash',fingerprint);end if;
 if p_method not in ('weekly','term','both','reprice_weekly','reprice_term') or p_method is null then raise exception 'Select a valid correction method.';end if;
 if p_start_date is null or paid<0 then raise exception 'A valid first repayment date and a reconciled payment balance are required.';end if;
 if p_method in ('weekly','both','reprice_weekly') and (p_weekly is null or p_weekly<=0 or p_weekly<>round(p_weekly,2)) then raise exception 'Enter a positive weekly amount with at most two decimals.';end if;
 if p_method in ('term','both','reprice_term') and (p_weeks is null or p_weeks<1 or p_weeks>96) then raise exception 'The full loan term must be between 1 and 96 weeks.';end if;
 total:=round(l.total_payable,2);principal:=round(l.loan_value,2);
 if total is null or total<=0 then raise exception 'The recorded total needs review.';end if;
 if p_method in ('reprice_weekly','reprice_term') then
 if not can_price then raise exception 'Only an administrator, CEO or branch manager can correct original loan pricing.';end if;
 if principal is null or principal<=0 then raise exception 'The financed principal needs review.';end if;
 fees:=round(principal*0.06,2);
 if p_method='reprice_weekly' then
 weeks:=null;
 for n in 1..96 loop
 interest:=round(principal*monthly/100*n/4,2);total:=round(principal+fees+interest,2);
 if total<=p_weekly*n then weeks:=n;exit;end if;
 end loop;
 if weeks is null then raise exception 'The weekly amount cannot repay the standard-priced loan within 96 weeks.';end if;
 weekly:=p_weekly;
 else
 weeks:=p_weeks;interest:=round(principal*monthly/100*weeks/4,2);total:=round(principal+fees+interest,2);weekly:=ceil(total*100/weeks)/100;
 end if;
 elsif p_method='term' then weeks:=p_weeks;weekly:=ceil(total*100/weeks)/100;
 else weekly:=p_weekly;weeks:=ceil(total/weekly)::integer;
 if p_method='both' and weeks<>p_weeks then raise exception 'Weekly amount and full term do not cover the recorded total. Use Change weekly to calculate the term, or choose a pricing correction.';end if;
 end if;
 if weeks<1 or weeks>96 then raise exception 'The resulting full term exceeds 96 weeks.';end if;
 last_payment:=round(total-weekly*(weeks-1),2);
 if last_payment<=0 or last_payment>weekly then raise exception 'The term cannot be represented by these weekly payments. Choose a shorter term.';end if;
 if total+0.005<paid then raise exception 'The corrected total is below payments already credited. Reconcile the overpayment separately; no receipts were changed.';end if;
 result:=jsonb_build_object('loan_id',l.id,'method',p_method,'total_payable',total,'paid',round(paid,2),'outstanding',round(greatest(0,total-paid),2),
 'weekly_installment',weekly,'full_term_weeks',weeks,'remaining_payments',ceil(greatest(0,total-paid)/weekly),
 'start_date',p_start_date,'expected_end_date',p_start_date+7*(weeks-1),'final_installment',last_payment,
 'monthly_rate',monthly,'pricing_changed',p_method in ('reprice_weekly','reprice_term'),'snapshot_hash',fingerprint);
 if not coalesce(p_apply,false) then return result;end if;
 if p_expected_hash is distinct from fingerprint then raise exception 'Loan, payments or interest setting changed. Reopen the correction and review the current figures.';end if;
 update public.pb_loans set weekly_installment=weekly,total_payable=total,agreed_term_weeks=weeks,start_date=p_start_date,
 expected_end_date=p_start_date+7*(weeks-1),updated_at=now() where id=l.id returning * into saved;
 if saved.total_payable is distinct from total or saved.weekly_installment is distinct from weekly or saved.expected_end_date is distinct from p_start_date+7*(weeks-1) then raise exception 'A database rule changed the correction. All changes rolled back for review.';end if;
 result:=result||jsonb_build_object('applied',true,'already_applied',false,'loan',to_jsonb(saved));
 insert into wamama_restructure_private.changes(request_id,business_id,loan_id,actor_id,instructions,loan_before,result)
 values(p_request_id,actor.business_id::text,l.id::text,actor.id::text,instructions,to_jsonb(l),result);
 return result;
end;$$;
revoke all on function public.pb_restructure_loan(text,text,numeric,integer,date,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.pb_restructure_loan(text,text,numeric,integer,date,text,text,text,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
select 'Loan restructure/pricing correction installed; existing loans and receipts unchanged during setup' result;
