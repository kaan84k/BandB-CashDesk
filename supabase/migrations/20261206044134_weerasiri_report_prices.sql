create sequence public.cashdesk_weerasiri_price_changes;

create table public.cashdesk_weerasiri_prices (
  change_no bigint primary key,
  branch_id uuid not null references public.branches(id) on delete cascade,
  kind text not null check (kind in ('outlet_close', 'confirmed')),
  source_key text not null check (source_key ~ '^[A-Za-z0-9_-]{1,96}$'),
  product_id text check (product_id ~ '^[0-9]{1,20}$'),
  price_day date,
  amount_minor bigint check (amount_minor between 0 and 999999999),
  source_revision bigint,
  recorded_by uuid default auth.uid(),
  recorded_at timestamptz not null default clock_timestamp(),
  check ((kind = 'outlet_close' and product_id is not null and price_day is not null
        and source_revision is not null and source_revision > 0)
    or (kind = 'confirmed' and amount_minor is not null and product_id is null
        and price_day is null and source_revision is null and recorded_by is not null))
);

alter sequence public.cashdesk_weerasiri_price_changes owned by public.cashdesk_weerasiri_prices.change_no;
create index cashdesk_weerasiri_price_cursor on public.cashdesk_weerasiri_prices(branch_id, change_no);
create unique index cashdesk_weerasiri_dated_price on public.cashdesk_weerasiri_prices(branch_id, product_id, price_day)
  where kind = 'outlet_close';

alter table public.cashdesk_weerasiri_prices enable row level security;
revoke all on public.cashdesk_weerasiri_prices from public, anon, authenticated;
revoke all on sequence public.cashdesk_weerasiri_price_changes from public, anon, authenticated;
grant select on public.cashdesk_weerasiri_prices to authenticated;
grant insert (branch_id, kind, source_key, amount_minor) on public.cashdesk_weerasiri_prices to authenticated;
grant all on public.cashdesk_weerasiri_prices to service_role;
grant usage on sequence public.cashdesk_weerasiri_price_changes to authenticated, service_role;

create policy read_weerasiri_price on public.cashdesk_weerasiri_prices for select to authenticated
  using ((select public.cashdesk_role()) in ('owner', 'manager') and public.cashdesk_branch_access(branch_id));

create policy confirm_weerasiri_selling_price on public.cashdesk_weerasiri_prices for insert to authenticated
  with check (
    kind = 'confirmed' and (select public.cashdesk_role()) in ('owner', 'manager') and public.cashdesk_branch_access(branch_id)
    and exists (
      select 1 from public.cashdesk_weerasiri_events movement
      where movement.branch_id = cashdesk_weerasiri_prices.branch_id and movement.source = 'outlet'
        and movement.id = source_key and movement.event->>'kind' = 'dispatch'
    )
  );

create function public.cashdesk_order_weerasiri_prices() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.branch_id::text, 214132));
  new.change_no := nextval('public.cashdesk_weerasiri_price_changes');
  return new;
end $$;

revoke all on function public.cashdesk_order_weerasiri_prices() from public, anon, authenticated;
create trigger cashdesk_order_weerasiri_prices before insert or update on public.cashdesk_weerasiri_prices
for each row execute function public.cashdesk_order_weerasiri_prices();

-- Price references use their own table so CashDesk sessions on older builds can still read movements.
create function public.cashdesk_accept_weerasiri_batch(token text, events jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  feed public.cashdesk_weerasiri_feeds%rowtype;
  movements jsonb;
  prices jsonb;
  incoming jsonb;
begin
  if jsonb_typeof(events) is distinct from 'array' or jsonb_array_length(events) > 100 then
    raise exception 'Invalid feed data.' using errcode = '22023';
  end if;
  select * into feed from public.cashdesk_weerasiri_feeds
    where token_hash = sha256(convert_to(token, 'UTF8')) and enabled;
  if not found then
    raise exception 'Feed is not authorised.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(value) filter (where value->>'kind' is distinct from 'outlet_price'), '[]'::jsonb),
    coalesce(jsonb_agg(value) filter (where value->>'kind' = 'outlet_price'), '[]'::jsonb)
  into movements, prices from jsonb_array_elements(events);
  if jsonb_array_length(prices) > 0 and feed.source <> 'outlet' then
    raise exception 'The Outlet feed must supply its closing prices.' using errcode = '42501';
  end if;

  perform public.cashdesk_accept_weerasiri_feed(token, movements);
  for incoming in select value from jsonb_array_elements(prices) loop
    insert into public.cashdesk_weerasiri_prices(branch_id, kind, source_key, product_id, price_day, amount_minor, source_revision)
      values (feed.branch_id, 'outlet_close', incoming->>'id', incoming->>'productId',
        (incoming->>'day')::date, (incoming->>'amountMinor')::bigint, (incoming->>'revision')::bigint)
    on conflict (branch_id, product_id, price_day) where kind = 'outlet_close'
    do update set amount_minor = excluded.amount_minor, source_revision = excluded.source_revision, recorded_at = clock_timestamp()
    where excluded.source_revision > cashdesk_weerasiri_prices.source_revision;
  end loop;
end $$;

revoke all on function public.cashdesk_accept_weerasiri_batch(text, jsonb) from public, anon, authenticated;
grant execute on function public.cashdesk_accept_weerasiri_batch(text, jsonb) to service_role;

-- Allow receipts dated before the pilot started when a real dispatch matches them.
alter policy weerasiri_add_manual_sale on public.cashdesk_weerasiri_sales
  with check (
    public.cashdesk_role() in ('owner', 'manager') and public.cashdesk_branch_access(branch_id)
    and exists (
      select 1 from public.cashdesk_weerasiri_feeds feed
      where feed.branch_id = cashdesk_weerasiri_sales.branch_id and feed.source = 'manual' and feed.enabled
    )
    and exists (
      select 1 from public.cashdesk_weerasiri_events movement
      where movement.branch_id = cashdesk_weerasiri_sales.branch_id and movement.source = 'outlet'
        and movement.id = dispatch_id and movement.event->>'kind' = 'dispatch'
        and (sold_at at time zone 'Asia/Colombo')::date >= (movement.event->>'day')::date
    )
  );

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.cashdesk_weerasiri_prices;
  end if;
end $$;
