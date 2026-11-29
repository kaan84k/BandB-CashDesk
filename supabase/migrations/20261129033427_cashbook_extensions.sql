begin;

alter table public.transactions add column owner_withdrawal boolean not null default false;
alter table public.transactions add constraint owner_withdrawal_movement check (
  not owner_withdrawal or (transaction_type='expense' and method='transfer' and
    transfer_id is null and cash_day_id is null and cheque_id is null and supplier_id is null)
);

create table public.personal_accounts (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 160),
  opening_balance bigint not null check (opening_balance between 0 and 999999999999),
  primary key (user_id,id)
);

create table public.personal_entries (
  user_id uuid not null,
  id uuid not null,
  account_id uuid not null,
  day date not null,
  kind text not null check (kind in ('expense','withdrawal')),
  category text not null check (length(btrim(category)) between 1 and 160),
  description text not null check (length(btrim(description)) between 1 and 160),
  amount bigint not null check (amount between 1 and 999999999999),
  business_transaction_id uuid unique references public.transactions(id),
  primary key (user_id,id),
  foreign key (user_id,account_id) references public.personal_accounts(user_id,id) on delete cascade,
  check ((kind='withdrawal') = (business_transaction_id is not null))
);
create index personal_entries_user_account on public.personal_entries(user_id,account_id);

create table public.supplier_purchases (
  id uuid primary key,
  company_id uuid not null,
  branch_id uuid not null,
  account_id uuid not null,
  supplier text not null check (length(btrim(supplier)) between 1 and 160),
  purchase_date date not null,
  items jsonb not null check (jsonb_typeof(items)='array' and jsonb_array_length(items) between 1 and 50),
  total bigint not null check (total between 1 and 999999999999),
  paid_date date check (paid_date >= purchase_date),
  transaction_id uuid unique references public.transactions(id),
  foreign key (company_id,branch_id,account_id) references public.accounts(company_id,branch_id,id),
  check ((paid_date is null) = (transaction_id is null))
);
create index supplier_purchases_branch on public.supplier_purchases(branch_id,purchase_date);
create index supplier_purchases_account on public.supplier_purchases(company_id,branch_id,account_id);

alter table public.personal_accounts enable row level security;
alter table public.personal_entries enable row level security;
alter table public.supplier_purchases enable row level security;

create policy personal_accounts_read on public.personal_accounts for select to authenticated
  using (user_id=(select auth.uid()) and (select public.cashdesk_role()) in ('owner','manager'));
create policy personal_entries_read on public.personal_entries for select to authenticated
  using (user_id=(select auth.uid()) and (select public.cashdesk_role()) in ('owner','manager'));
create policy supplier_purchases_read on public.supplier_purchases for select to authenticated
  using ((select public.cashdesk_role()) in ('owner','manager') and public.cashdesk_branch_access(branch_id));

revoke all on public.personal_accounts,public.personal_entries,public.supplier_purchases from public,anon,authenticated;
grant select on public.personal_accounts,public.personal_entries,public.supplier_purchases to authenticated;
grant all on public.personal_accounts,public.personal_entries,public.supplier_purchases to service_role;

alter function public.cashdesk_apply_command(jsonb) rename to cashdesk_apply_cafe_command;

create function public.cashdesk_apply_command(command jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  p jsonb := command->'payload';
  op text := command->>'type';
  actor uuid := auth.uid();
  actor_role text := public.cashdesk_role();
  company uuid := public.cashdesk_company();
  entity uuid;
  branch uuid;
  day date;
  local_today date := (now() at time zone 'Asia/Colombo')::date;
  account public.accounts%rowtype;
  purchase public.supplier_purchases%rowtype;
  personal_account uuid;
  item jsonb;
  items jsonb := '[]'::jsonb;
  quantity numeric;
  unit_price bigint;
  total numeric := 0;
  movement uuid;
begin
  if op is null or op not in ('addPersonalAccount','addPersonalExpense','addOwnerWithdrawal','addSupplierPurchase','paySupplierPurchase') then
    perform public.cashdesk_apply_cafe_command(command);
    return;
  end if;
  if actor is null or company is null then raise exception 'Workspace membership required'; end if;
  entity := (p->>'id')::uuid;
  if entity is null then raise exception 'Record ID required'; end if;

  if op in ('addPersonalAccount','addPersonalExpense','addOwnerWithdrawal') then
    if actor_role not in ('owner','manager') then raise exception 'Personal cashbook access required' using errcode='42501'; end if;
    if op='addPersonalAccount' then
      insert into public.personal_accounts(user_id,id,name,opening_balance)
      values(actor,entity,btrim(p->>'name'),public.cashdesk_hr_int(p,'openingBalance'));
      return;
    end if;
    personal_account := (p->>'accountId')::uuid;
    if not exists (select 1 from public.personal_accounts where user_id=actor and id=personal_account) then
      raise exception 'Choose an account from your personal cashbook';
    end if;
    day := (p->>'date')::date;
    if day is null or day>local_today then raise exception 'Enter a date no later than today'; end if;
    total := public.cashdesk_hr_int(p,'amount');
    if total<=0 then raise exception 'Amount must be greater than zero'; end if;
    if op='addPersonalExpense' then
      insert into public.personal_entries(user_id,id,account_id,day,kind,category,description,amount)
      values(actor,entity,personal_account,day,'expense',btrim(p->>'category'),btrim(p->>'description'),total);
      return;
    end if;

    if actor_role<>'owner' then raise exception 'Only an owner can record a withdrawal' using errcode='42501'; end if;
    -- Serialize with membership changes before posting a business movement.
    perform 1 from public.companies where id=company for no key update;
    if public.cashdesk_role() is distinct from 'owner' then raise exception 'Owner access required' using errcode='42501'; end if;
    movement := gen_random_uuid();
    perform public.cashdesk_apply_cafe_command(jsonb_build_object('type','addTransaction','payload',
      jsonb_build_object('id',movement,'branchId',p->>'branchId','accountId',p->>'businessAccountId','date',day,
        'type','expense','amount',total,'method','transfer','category','Owner withdrawal','description','Owner withdrawal')));
    update public.transactions set owner_withdrawal=true where id=movement;
    insert into public.personal_entries(user_id,id,account_id,day,kind,category,description,amount,business_transaction_id)
    values(actor,entity,personal_account,day,'withdrawal','Owner withdrawal','From business',total,movement);
    return;
  end if;

  day := (p->>'date')::date;
  if day is null or day>local_today then raise exception 'Enter a date no later than today'; end if;

  if op='addSupplierPurchase' then
    branch := (p->>'branchId')::uuid;
    if not public.cashdesk_branch_access(branch) then raise exception 'No access to this branch'; end if;
    if jsonb_typeof(p->'paid') is distinct from 'boolean' then raise exception 'Choose a payment status'; end if;
    if jsonb_typeof(p->'items') is distinct from 'array' then raise exception 'Add at least one purchase item'; end if;
    if jsonb_array_length(p->'items') not between 1 and 50 then raise exception 'Add between 1 and 50 purchase items'; end if;
    for item in select value from jsonb_array_elements(p->'items') loop
      if jsonb_typeof(item->'quantity') is distinct from 'number' then raise exception 'Enter a quantity'; end if;
      quantity := (item->>'quantity')::numeric;
      if quantity<=0 or quantity>999999 or trunc(quantity,3)<>quantity then raise exception 'Enter a valid quantity with up to three decimal places'; end if;
      unit_price := public.cashdesk_hr_int(item,'unitPrice');
      if jsonb_typeof(item->'name') is distinct from 'string' or length(btrim(item->>'name')) not between 1 and 160 then
        raise exception 'Enter an item name';
      end if;
      items := items || jsonb_build_object('name',btrim(item->>'name'),'quantity',quantity,'unitPrice',unit_price);
      total := total + round(quantity * unit_price);
    end loop;
    if total not between 1 and 999999999999 then raise exception 'Enter a purchase total greater than zero within the supported amount'; end if;
    if jsonb_typeof(p->'supplier') is distinct from 'string' then raise exception 'Enter a supplier name'; end if;
    insert into public.supplier_purchases(id,company_id,branch_id,account_id,supplier,purchase_date,items,total)
    values(entity,company,branch,(p->>'accountId')::uuid,btrim(p->>'supplier'),day,items,total)
    returning * into purchase;

    if not (p->>'paid')::boolean then
      insert into public.audit_logs(company_id,branch_id,actor_id,actor_name,action,entity_id)
      select company,branch,actor,name,op,entity from public.members where id=actor;
      return;
    end if;
  else
    select * into purchase from public.supplier_purchases s where s.id=entity and s.company_id=company
      and public.cashdesk_branch_access(s.branch_id) for update;
    if not found then raise exception 'Purchase is unavailable'; end if;
    if purchase.transaction_id is not null then raise exception 'Purchase is already paid'; end if;
    if day<purchase.purchase_date then raise exception 'Payment date cannot be before the purchase date'; end if;
  end if;

  select * into account from public.accounts where id=(p->>'accountId')::uuid and company_id=company and branch_id=purchase.branch_id;
  if not found then raise exception 'Choose a payment account in your business'; end if;
  perform public.cashdesk_apply_cafe_command(jsonb_build_object('type','addTransaction','payload',
    jsonb_build_object('id',entity,'branchId',purchase.branch_id,'accountId',account.id,'date',day,
      'type','expense','amount',purchase.total,'method',case when account.account_type='bank' then 'transfer' else 'cash' end,
      'category','Supplier purchase','description',purchase.supplier)));
  update public.supplier_purchases set account_id=account.id,paid_date=day,transaction_id=entity where id=entity;
end $$;
revoke all on function public.cashdesk_apply_command(jsonb) from public,anon,authenticated,service_role;

create or replace function public.cashdesk_mutate(command jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  company uuid:=public.cashdesk_company(); actor uuid:=auth.uid(); request uuid;
  receipt public.operation_requests%rowtype; content jsonb:=command-'requestId';
begin
  if actor is null or company is null then raise exception 'Workspace membership required'; end if;
  if public.cashdesk_role()='staff' then
    if command->>'type' is null or command->>'type' not in ('addTransaction','addCheque','transfer','openDay','closeDay','addSupplierPurchase') then
      raise exception 'Data-entry staff cannot perform this operation' using errcode='42501';
    end if;
    if command->>'type' in ('openDay','closeDay') and length(btrim(coalesce(command->'payload'->>'notes','')))=0 then
      raise exception 'Add a note to your cash count';
    end if;
  end if;
  if command->>'type'='setMemberRole' then
    if public.cashdesk_role()<>'owner' then raise exception 'Only the owner can manage team roles' using errcode='42501'; end if;
    perform 1 from public.companies where id=company for update;
    if public.cashdesk_role() is distinct from 'owner' then raise exception 'Owner access required' using errcode='42501'; end if;
    if not exists(select 1 from public.members where id=(command->'payload'->>'id')::uuid and company_id=company and removed_at is null) then raise exception 'Team member not found'; end if;
    if command->'payload'->>'role' is null or command->'payload'->>'role' not in ('owner','manager','staff') then raise exception 'Invalid role'; end if;
    if command->'payload'->>'role'<>'owner' and exists(select 1 from public.members where id=(command->'payload'->>'id')::uuid and role='owner')
      and (select count(*) from public.members where company_id=company and role='owner' and removed_at is null)<=1 then raise exception 'Keep at least one owner'; end if;
  end if;
  request:=nullif(command->>'requestId','')::uuid;
  -- Stable entity IDs make older add-record clients safe to retry as well.
  if request is null and command->>'type' like 'add%' then request:=(command->'payload'->>'id')::uuid; end if;
  if request is null then if command->>'type'='removeMember' then perform public.cashdesk_remove_member((command->'payload'->>'id')::uuid); elsif command->>'type' in ('saveEmployee','setAttendance','approvePayroll','voidPayroll','payPayroll','addAdvance') then perform public.cashdesk_apply_hr_command(command); else perform public.cashdesk_apply_command(command); end if; return; end if;
  insert into public.operation_requests(company_id,request_id,actor_id,command)
    values(company,request,actor,content) on conflict do nothing;
  select * into receipt from public.operation_requests where company_id=company and request_id=request for update;
  if receipt.actor_id<>actor or receipt.command is distinct from content then
    raise exception 'This request was already used with different details. Refresh your workspace before making another change.';
  end if;
  if receipt.completed then return; end if;
  if command->>'type'='removeMember' then perform public.cashdesk_remove_member((command->'payload'->>'id')::uuid); elsif command->>'type' in ('saveEmployee','setAttendance','approvePayroll','voidPayroll','payPayroll','addAdvance') then perform public.cashdesk_apply_hr_command(command); else perform public.cashdesk_apply_command(command); end if;
  update public.operation_requests set completed=true where company_id=company and request_id=request;
end $$;

create or replace function public.cashdesk_snapshot() returns jsonb language sql stable security invoker set search_path='' as $$
  select public.cashdesk_snapshot_base()||jsonb_build_object(
    'employment',case when public.cashdesk_role()='owner' then public.cashdesk_hr_snapshot() else jsonb_build_object('employees','[]'::jsonb,'attendance','[]'::jsonb,'payrolls','[]'::jsonb,'advances','[]'::jsonb,'payments','[]'::jsonb) end,
    'companyName',(select name from public.companies where id=public.cashdesk_company()),
    'transactions',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'type',transaction_type,'amount',(amount*100)::bigint,'category',category,'description',description,'date',transaction_date,'method',method,'supplierId',supplier_id,'chequeId',cheque_id,'transferId',transfer_id,'cashDayId',cash_day_id,'countKind',count_kind,'ownerWithdrawal',owner_withdrawal) order by transaction_date desc,id) from public.transactions),'[]'::jsonb),
    'transfers',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'fromAccountId',from_account_id,'toAccountId',to_account_id,'amount',(amount*100)::bigint,'date',transfer_date,'description',description) order by transfer_date desc) from public.bank_transfers),'[]'::jsonb),
    'personal',jsonb_build_object(
      'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'openingBalance',opening_balance) order by name,id) from public.personal_accounts where user_id=(select auth.uid())),'[]'::jsonb),
      'entries',coalesce((select jsonb_agg(jsonb_build_object('id',id,'accountId',account_id,'date',day,'kind',kind,'category',category,'description',description,'amount',amount,'businessTransactionId',business_transaction_id) order by day desc,id) from public.personal_entries where user_id=(select auth.uid())),'[]'::jsonb)),
    'purchases',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'supplier',supplier,'date',purchase_date,'items',items,'paidDate',paid_date,'transactionId',transaction_id) order by purchase_date desc,id) from public.supplier_purchases),'[]'::jsonb),
    'cashDays',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'date',day_date,'opening',(opening_count*100)::bigint,'openingLedger',(opening_ledger*100)::bigint,'closing',(closing_count*100)::bigint,'expectedClosing',(expected_closing*100)::bigint,'notes',notes) order by day_date desc) from public.cash_days),'[]'::jsonb)
  )
$$;
create or replace function public.cashdesk_health() returns jsonb language sql stable security invoker set search_path='' as $$select jsonb_build_object('app','bb-cashdesk','schemaVersion',8)$$;
notify pgrst,'reload schema';
commit;
