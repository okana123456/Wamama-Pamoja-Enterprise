-- Prevent new incorrect loan/order links. Does not rewrite historical loans or balances.
-- Shared Sold Items forms remain valid only for clients explicitly listed in form rows.
begin;
create schema if not exists wamama_order_private;
revoke all on schema wamama_order_private from public,anon,authenticated;
create or replace function wamama_order_private.link_kind(p_loan jsonb,p_order jsonb)
returns text language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare meta jsonb;
begin
 if nullif(p_loan->>'order_id','') is null then return 'NO_ORDER_LINK';end if;
 if p_order is null then return 'MISSING_ORDER';end if;
 if p_loan->>'business_id' is distinct from p_order->>'business_id' then return 'BUSINESS_MISMATCH';end if;
 if nullif(p_loan->>'member_id','') is null then return 'MISSING_CLIENT';end if;
 if nullif(p_order->>'member_id','') is not null then
  if p_order->>'member_id'=p_loan->>'member_id' then return 'VALID_INDIVIDUAL_ORDER';end if;
  return 'DIFFERENT_CLIENT_ORDER';
 end if;
 begin meta:=nullif(p_order->>'notes','')::jsonb;
 exception when invalid_text_representation then return 'UNASSIGNED_ORDER_NOT_VERIFIABLE';end;
 if meta->>'source' is distinct from 'sold_items' or jsonb_typeof(meta->'rows') is distinct from 'array' then return 'UNASSIGNED_ORDER_NOT_VERIFIABLE';end if;
 if nullif(p_order->>'group_id','') is not null and p_order->>'group_id' is distinct from p_loan->>'group_id' then return 'SOLD_FORM_GROUP_MISMATCH';end if;
 if not exists(select 1 from jsonb_array_elements(meta->'rows') x where x->>'member_id'=p_loan->>'member_id'
   and (nullif(x->>'loan_id','') is null or x->>'loan_id'=p_loan->>'id')) then return 'CLIENT_NOT_LISTED_IN_SOLD_FORM';end if;
 return 'VALID_SHARED_SOLD_FORM';
end;$$;
revoke all on function wamama_order_private.link_kind(jsonb,jsonb) from public,anon,authenticated;
create or replace function wamama_order_private.guard_loan_link()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare parent jsonb; kind text;
begin
 if tg_op='UPDATE' and new.order_id is not distinct from old.order_id and new.member_id is not distinct from old.member_id
 and new.business_id is not distinct from old.business_id and new.group_id is not distinct from old.group_id and new.id is not distinct from old.id then return new;end if;
 -- Loans imported without an order remain supported. A supplied order must be valid.
 if new.order_id is null then
  if tg_op='UPDATE' and old.order_id is not null then raise exception 'An existing order link cannot be silently cleared. Review the original order first.';end if;
  return new;end if;
 perform 1 from public.pb_members m where m.id::text=new.member_id::text and m.business_id::text=new.business_id::text for share;
 if not found then raise exception 'The loan client does not exist in this business.';end if;
 select to_jsonb(o) into parent from public.pb_orders o where o.id::text=new.order_id::text for share;
 kind:=wamama_order_private.link_kind(to_jsonb(new),parent);
 if kind not in ('VALID_INDIVIDUAL_ORDER','VALID_SHARED_SOLD_FORM') then
 raise exception 'Loan not saved: its order does not match this client and business (%). Correct the order reference first.',kind;end if;
 return new;
end;$$;
revoke all on function wamama_order_private.guard_loan_link() from public,anon,authenticated;
drop trigger if exists pb_guard_loan_order_link on public.pb_loans;
create trigger pb_guard_loan_order_link before insert or update of id,order_id,member_id,business_id,group_id on public.pb_loans
 for each row execute function wamama_order_private.guard_loan_link();
create or replace function wamama_order_private.guard_order_links()
returns trigger language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare linked record; kind text;
begin
 if tg_op='DELETE' then
  if exists(select 1 from public.pb_loans l where l.order_id::text=old.id::text) then
   raise exception 'This order still has linked loans. Resolve those loans before deleting the order.';end if;
  return old;
 end if;
 if new.id is not distinct from old.id and new.business_id is not distinct from old.business_id and new.member_id is not distinct from old.member_id
 and new.group_id is not distinct from old.group_id and new.notes is not distinct from old.notes then return new;end if;
 for linked in select to_jsonb(l) row_data from public.pb_loans l where l.order_id::text=old.id::text loop
  if new.id is distinct from old.id then raise exception 'An order ID cannot change while loans reference it.';end if;
  kind:=wamama_order_private.link_kind(linked.row_data,to_jsonb(new));
  if kind not in ('VALID_INDIVIDUAL_ORDER','VALID_SHARED_SOLD_FORM') then
   raise exception 'Order change blocked: it would invalidate an existing loan link (%).',kind;end if;
 end loop;
 return new;
end;$$;
revoke all on function wamama_order_private.guard_order_links() from public,anon,authenticated;
drop trigger if exists pb_guard_order_loan_links on public.pb_orders;
create trigger pb_guard_order_loan_links before delete or update of id,business_id,member_id,group_id,notes on public.pb_orders
 for each row execute function wamama_order_private.guard_order_links();
create index if not exists pb_loans_order_reference_idx on public.pb_loans(order_id);
commit;
select 'Loan-order link protection installed; existing financial rows unchanged' as result;
