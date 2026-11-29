-- Install formal member exits. Existing clients and financial rows are unchanged.
begin;
alter table public.pb_members add column if not exists exited_at timestamptz;
alter table public.pb_members add column if not exists exited_by_staff_id text;
alter table public.pb_members add column if not exists exit_reason text;
create schema if not exists wamama_exit_private;
revoke all on schema wamama_exit_private from public,anon,authenticated;
create table if not exists wamama_exit_private.exit_history(
 id uuid primary key default gen_random_uuid(),business_id text not null,member_id text not null unique,
 approved_by text not null,reason text not null,approved_at timestamptz not null default now(),
 member_before jsonb not null,loan_checks jsonb not null);
alter table wamama_exit_private.exit_history enable row level security;
revoke all on wamama_exit_private.exit_history from public,anon,authenticated;

create or replace function public.pb_review_member_exit(p_member_id text,p_reason text default null,p_approve boolean default false)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare actor public.pb_staff%rowtype; member_row public.pb_members%rowtype;
 loan_checks jsonb; blockers jsonb:='[]'::jsonb; savings_balance numeric; deposits numeric; pending_count int; result jsonb;
begin
 select s.* into actor from public.pb_staff s where s.auth_user_id=auth.uid()
 and lower(coalesce(s.status::text,'active'))='active' limit 1;
 if not found or lower(actor.role::text) not in ('admin','ceo') then
 raise exception 'Only an active administrator or CEO can approve a client exit.'; end if;
 -- Lock before reading: an approval cannot race another financial write.
 if p_approve then
 lock table public.pb_loans,public.pb_repayments,public.pb_savings,public.pb_excess_payments,public.pb_orders in share row exclusive mode;
 end if;
 select m.* into member_row from public.pb_members m where m.id::text=p_member_id and m.business_id::text=actor.business_id::text for update;
 if not found then raise exception 'Client not found in your business.'; end if;
 if member_row.exited_at is not null then
 return jsonb_build_object('already_exited',true,'eligible',false,'exited_at',member_row.exited_at,'approved_by',member_row.exited_by_staff_id,'reason',member_row.exit_reason); end if;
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
 if not coalesce(p_approve,false) then return result; end if;
 if jsonb_array_length(blockers)>0 then return result; end if;
 if length(trim(coalesce(p_reason,'')))<5 then raise exception 'Enter an exit reason of at least five characters.'; end if;
 -- Paid active loans close regardless of their maturity dates. No cash row is created.
 update public.pb_loans l set status='completed' where l.business_id::text=actor.business_id::text and l.member_id::text=member_row.id::text
 and l.status='active' and exists(select 1 from jsonb_array_elements(loan_checks) x where x->>'loan_id'=l.id::text and not (x->>'blocks_exit')::boolean);
 insert into wamama_exit_private.exit_history(business_id,member_id,approved_by,reason,member_before,loan_checks)
 values(actor.business_id::text,member_row.id::text,actor.id::text,trim(p_reason),to_jsonb(member_row),loan_checks);
 update public.pb_members set status='inactive',exited_at=now(),exited_by_staff_id=actor.id::text,exit_reason=trim(p_reason),updated_at=now() where id=member_row.id;
 return result||jsonb_build_object('approved',true,'exited_at',now());
end;$$;
revoke all on function public.pb_review_member_exit(text,text,boolean) from public,anon;
grant execute on function public.pb_review_member_exit(text,text,boolean) to authenticated;

-- Exit metadata can only be created by the checked function and cannot be erased.
create or replace function wamama_exit_private.protect_member_exit()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
 if tg_op='DELETE' then
 if old.exited_at is not null then raise exception 'Exited client history cannot be deleted.'; end if;return old;end if;
 if tg_op='INSERT' then
 if new.exited_at is not null or new.exited_by_staff_id is not null or new.exit_reason is not null then raise exception 'Use the approved client exit process.';end if;return new;end if;
 if old.exited_at is not null and (new.exited_at is distinct from old.exited_at or new.exited_by_staff_id is distinct from old.exited_by_staff_id or new.exit_reason is distinct from old.exit_reason or new.status is distinct from old.status or new.business_id::text is distinct from old.business_id::text or new.id::text is distinct from old.id::text) then raise exception 'Exited client history cannot be reactivated or rewritten.'; end if;
 if old.exited_at is null and (new.exited_at is not null or new.exited_by_staff_id is not null or new.exit_reason is not null) and not exists(
 select 1 from wamama_exit_private.exit_history h where h.member_id=new.id::text and h.business_id=new.business_id::text and h.approved_at=new.exited_at and h.approved_by=new.exited_by_staff_id and h.reason=new.exit_reason
 ) then raise exception 'Use the approved client exit process.';end if;
 return new;
end;$$;
revoke all on function wamama_exit_private.protect_member_exit() from public,anon,authenticated;
drop trigger if exists pb_protect_member_exit on public.pb_members;
create trigger pb_protect_member_exit before insert or update or delete on public.pb_members for each row execute function wamama_exit_private.protect_member_exit();

create or replace function wamama_exit_private.protect_exited_financial_history()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare row_data jsonb; previous_data jsonb; m record;
begin
 if tg_op<>'DELETE' then row_data:=to_jsonb(new); end if;
 if tg_op<>'INSERT' then previous_data:=to_jsonb(old); end if;
 for m in select x.id,x.exited_at from public.pb_members x where
 (x.id::text=row_data->>'member_id' and x.business_id::text=row_data->>'business_id') or
 (x.id::text=previous_data->>'member_id' and x.business_id::text=previous_data->>'business_id') for share loop
 if m.exited_at is not null then raise exception 'This client has formally exited. Historical financial records are read-only.';end if;
 end loop;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;
revoke all on function wamama_exit_private.protect_exited_financial_history() from public,anon,authenticated;
do $$ declare t text; begin
 foreach t in array array['pb_loans','pb_repayments','pb_savings','pb_excess_payments','pb_orders'] loop
 execute format('drop trigger if exists pb_guard_exited_client on public.%I',t);
 execute format('create trigger pb_guard_exited_client before insert or update or delete on public.%I for each row execute function wamama_exit_private.protect_exited_financial_history()',t);
 end loop;
end;$$;
commit;
select 'Formal client exits installed; existing members and financial history unchanged' result,true exit_process_ready;
