-- Owner-only conservative repair helpers. No permissions granted to application/API users.
-- Requires wamama-loan-order-link-integrity.sql. This file alone changes no business rows.
begin;
create or replace function wamama_order_private.normalized_label(p_text text)
returns text language sql immutable set search_path=pg_catalog as $$
 select regexp_replace(lower(coalesce(p_text,'')),'[^a-z0-9]','','g')
$$;
create or replace function wamama_order_private.mobile_key(p_text text)
returns text language plpgsql immutable set search_path=pg_catalog as $$
declare phone text:=regexp_replace(coalesce(p_text,''),'[^0-9]','','g');
begin
 if phone like '254%' and length(phone)=12 then phone:='0'||substr(phone,4);end if;
 if phone ~ '^0[17][0-9]{8}$' then return phone;end if;
 return null;
end;$$;
create or replace function wamama_order_private.propose_legacy_ids(p_order jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public,pg_temp as $$
declare meta jsonb; proposed jsonb; linked record; candidate record; matched int; selected_index int;
 row_data jsonb; kind text; changed int:=0; identity_count int; principal numeric;
begin
 if current_user is distinct from (select pg_get_userbyid(n.nspowner) from pg_namespace n where n.nspname='wamama_order_private') then
 raise exception 'Run this reviewed repair as the existing database owner.';end if;
 if nullif(p_order->>'member_id','') is not null then return jsonb_build_object('eligible',false,'reason','Individual orders are outside this legacy form repair.');end if;
 begin meta:=(p_order->>'notes')::jsonb;
 exception when invalid_text_representation then return jsonb_build_object('eligible',false,'reason','Order notes are not valid JSON.');end;
 if meta->>'source' is distinct from 'sold_items' or jsonb_typeof(meta->'rows') is distinct from 'array' then
 return jsonb_build_object('eligible',false,'reason','Not a structured Sold Items form.');end if;
 proposed:=p_order;
 for linked in select to_jsonb(l) loan,m.full_name,m.phone,m.id client_id
 from public.pb_loans l left join public.pb_members m on m.id::text=l.member_id::text and m.business_id::text=l.business_id::text
 where l.order_id::text=p_order->>'id' order by l.id::text loop
  if linked.loan->>'business_id' is distinct from p_order->>'business_id' or linked.client_id is null then
   return jsonb_build_object('eligible',false,'reason','Missing client or cross-business loan requires review.');end if;
  kind:=wamama_order_private.link_kind(linked.loan,proposed);
  if kind in ('VALID_INDIVIDUAL_ORDER','VALID_SHARED_SOLD_FORM') then continue;end if;
  if kind<>'CLIENT_NOT_LISTED_IN_SOLD_FORM' then return jsonb_build_object('eligible',false,'reason',kind);end if;
  if wamama_order_private.mobile_key(linked.phone) is null then return jsonb_build_object('eligible',false,'reason','Client phone is missing or invalid; manual identity check required.');end if;
  select count(*) into identity_count from public.pb_members m where m.business_id::text=p_order->>'business_id'
   and wamama_order_private.normalized_label(m.full_name)=wamama_order_private.normalized_label(linked.full_name)
   and wamama_order_private.mobile_key(m.phone)=wamama_order_private.mobile_key(linked.phone);
  if identity_count<>1 then return jsonb_build_object('eligible',false,'reason','More than one profile has the same name and phone.');end if;
  begin principal:=coalesce(nullif(linked.loan->>'gross_loan_value','')::numeric,nullif(linked.loan->>'loan_value','')::numeric);
  exception when invalid_text_representation then principal:=null;end;
  matched:=0;selected_index:=null;
  for candidate in select value row_data,(ordinality-1)::int row_index from jsonb_array_elements(meta->'rows') with ordinality loop
   row_data:=candidate.row_data;
   if nullif(row_data->>'member_id','') is not null or nullif(row_data->>'loan_id','') is not null then continue;end if;
   if wamama_order_private.normalized_label(row_data->>'client_name')<>wamama_order_private.normalized_label(linked.full_name)
    or wamama_order_private.normalized_label(row_data->>'product')<>wamama_order_private.normalized_label(linked.loan->>'asset_name')
    or wamama_order_private.mobile_key(row_data->>'phone') is distinct from wamama_order_private.mobile_key(linked.phone) then continue;end if;
   begin
    if principal is null or nullif(row_data->>'loan_amount','')::numeric is null
     or abs((row_data->>'loan_amount')::numeric-principal)>=0.005 then continue;end if;
   exception when invalid_text_representation or numeric_value_out_of_range then continue;end;
   -- One form row must not ambiguously represent several loans of the same client/product/principal.
   if (select count(*) from public.pb_loans l where l.order_id::text=p_order->>'id' and l.business_id::text=p_order->>'business_id'
     and l.member_id::text=linked.client_id::text
     and wamama_order_private.normalized_label(l.asset_name)=wamama_order_private.normalized_label(row_data->>'product')
     and abs(coalesce(nullif(to_jsonb(l)->>'gross_loan_value','')::numeric,l.loan_value)-(row_data->>'loan_amount')::numeric)<0.005)<>1 then continue;end if;
   matched:=matched+1;selected_index:=candidate.row_index;
  end loop;
  if matched<>1 then return jsonb_build_object('eligible',false,'reason','No unique match on current name, phone, product and original principal for every linked loan.','loan_id',linked.loan->>'id');end if;
  row_data:=(meta->'rows'->selected_index)||jsonb_build_object('member_id',linked.client_id::text,'loan_id',linked.loan->>'id');
  meta:=jsonb_set(meta,array['rows',selected_index::text],row_data);
  proposed:=jsonb_set(p_order,'{notes}',to_jsonb(meta::text));changed:=changed+1;
 end loop;
 if changed=0 then return jsonb_build_object('eligible',false,'reason','No missing IDs need repair.');end if;
 return jsonb_build_object('eligible',true,'rows_enriched',changed,'notes_after',meta::text);
end;$$;
revoke all on function wamama_order_private.normalized_label(text),wamama_order_private.mobile_key(text),wamama_order_private.propose_legacy_ids(jsonb) from public,anon,authenticated;
create table if not exists wamama_order_private.legacy_id_repair_history(
 repair_id uuid primary key default gen_random_uuid(),business_id text not null,order_id text not null,
 repaired_at timestamptz not null default now(),operator text not null,
 order_before jsonb not null,notes_after text not null,rows_enriched int not null);
alter table wamama_order_private.legacy_id_repair_history enable row level security;
revoke all on wamama_order_private.legacy_id_repair_history from public,anon,authenticated;
commit;
