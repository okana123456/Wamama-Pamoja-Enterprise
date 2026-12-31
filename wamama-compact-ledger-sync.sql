-- Wamama hqxanetwkvmcfaaewnzl. Additive setup; no money or client rows changed.
-- Confirm a database backup first. Compatible with the existing website.
begin;
create table if not exists public.pb_ledger_delete_versions (
  business_id text not null,
  table_name text not null check (table_name in ('pb_savings','pb_repayments','pb_excess_payments')),
  revision bigint not null default 0,
  primary key (business_id,table_name)
);
alter table public.pb_ledger_delete_versions enable row level security;
revoke all on public.pb_ledger_delete_versions from public,anon,authenticated;
grant select on public.pb_ledger_delete_versions to authenticated;
drop policy if exists pb_ledger_version_read on public.pb_ledger_delete_versions;
create policy pb_ledger_version_read on public.pb_ledger_delete_versions for select to authenticated
using (business_id in (select s.business_id from public.pb_staff s
  where s.auth_user_id=(select auth.uid()) and s.status='active'));

-- A deletion invalidates that business's cached ledger, without distributing
-- deleted clients' identities or financial details in a public tombstone feed.
create or replace function public.pb_bump_ledger_delete_version()
returns trigger language plpgsql security definer
set search_path = pg_catalog,public,pg_temp as $$
begin
  if old.business_id is not null then
    insert into public.pb_ledger_delete_versions(business_id,table_name,revision)
    values(old.business_id,tg_table_name,1)
    on conflict(business_id,table_name) do update
      set revision=pb_ledger_delete_versions.revision+1;
  end if;
  return old;
end $$;
revoke all on function public.pb_bump_ledger_delete_version() from public,anon,authenticated;
do $$ declare name text; begin
  foreach name in array array['pb_savings','pb_repayments','pb_excess_payments'] loop
    execute format('drop trigger if exists pb_ledger_delete_version on public.%I',name);
    execute format('create trigger pb_ledger_delete_version after delete on public.%I for each row execute function public.pb_bump_ledger_delete_version()',name);
    execute format('create index if not exists %I on public.%I (business_id,updated_at,id)',name||'_compact_sync_idx',name);
  end loop;
end $$;

create or replace function public.pb_compact_ledger_page(
  p_table text, p_since timestamptz default null, p_after uuid default null,
  p_revision text default null, p_limit integer default 2000
) returns jsonb language plpgsql stable security invoker
set search_path = pg_catalog,public,pg_temp as $$
declare
  biz text; identities integer; revision text; cols jsonb; expressions text;
  packed jsonb; n bigint; last_id text; checked timestamptz:=statement_timestamp();
begin
  if p_table not in ('pb_savings','pb_repayments','pb_excess_payments') or p_table is null then
    raise exception 'Unsupported ledger' using errcode='22023';
  end if;
  select count(*),min(s.business_id) into identities,biz from public.pb_staff s
    where s.auth_user_id=(select auth.uid()) and s.status='active';
  if identities<>1 or biz is null then
    raise exception 'Active staff account required' using errcode='42501';
  end if;
  if p_limit is null or p_limit<1 or p_limit>2000 then
    raise exception 'Invalid page size' using errcode='22023';
  end if;
  select coalesce((select v.revision::text from public.pb_ledger_delete_versions v
    where v.business_id=biz and v.table_name=p_table),'0') into revision;
  if p_revision is not null and p_revision<>revision then
    return jsonb_build_object('version',1,'reset',true,'revision',revision,'checkedAt',checked);
  end if;
  -- Column order is advertised with each bounded page. Nulls, dates, exact
  -- source values and old pending records are retained; no financial formula.
  select jsonb_agg(a.attname order by a.attnum),
    string_agg(format('t.%I',a.attname),',' order by a.attnum)
    into cols,expressions from pg_attribute a
    where a.attrelid=to_regclass('public.'||p_table) and a.attnum>0 and not a.attisdropped;
  execute format($query$
    select coalesce(jsonb_agg(q.packed order by q.id),'[]'::jsonb),count(*),max(q.id::text)
    from (select t.id,jsonb_build_array(%s) as packed from public.%I t
      where t.business_id=$1 and ($2::timestamptz is null or t.updated_at >= $2)
        and ($3::uuid is null or t.id > $3)
      order by t.id limit $4) q
  $query$,expressions,p_table) into packed,n,last_id using biz,p_since,p_after,p_limit;
  return jsonb_build_object('version',1,'reset',false,'columns',cols,'rows',packed,
    'nextId',case when n=p_limit then last_id else null end,
    'revision',revision,'checkedAt',checked);
end $$;
revoke all on function public.pb_compact_ledger_page(text,timestamptz,uuid,text,integer) from public,anon;
grant execute on function public.pb_compact_ledger_page(text,timestamptz,uuid,text,integer) to authenticated;
notify pgrst,'reload schema';
commit;

-- Read-only setup verification (not a financial reconciliation).
select 'Compact ledger transport installed; financial rows unchanged' as result,
  has_function_privilege('authenticated','public.pb_compact_ledger_page(text,timestamptz,uuid,text,integer)','execute') as signed_in_allowed,
  has_function_privilege('anon','public.pb_compact_ledger_page(text,timestamptz,uuid,text,integer)','execute') as signed_out_allowed;
