begin;

alter table public.supplier_purchases
  drop constraint supplier_purchases_total_check,
  add constraint supplier_purchases_total_check check (total between 0 and 999999999999),
  add column reference text check (length(btrim(reference)) between 1 and 80),
  add column due_date date check (due_date >= purchase_date),
  add column supplier_id uuid,
  add foreign key (company_id,branch_id,supplier_id) references public.suppliers(company_id,branch_id,id),
  add unique (company_id,branch_id,id),
  add check (total > 0 or (reference is not null and transaction_id is null));

create unique index supplier_delivery_reference
  on public.supplier_purchases(company_id,branch_id,lower(supplier),lower(reference)) where reference is not null;
create index supplier_purchase_supplier on public.supplier_purchases(company_id,branch_id,supplier_id);

-- Every installment is a real cashbook movement. The original transaction_id
-- remains the final payment link for single-payment purchases and old clients.
alter table public.transactions add column purchase_id uuid,
  add column purchase_note text check (purchase_note is null or (purchase_id is not null and length(purchase_note)<=300)),
  add foreign key (company_id,branch_id,purchase_id) references public.supplier_purchases(company_id,branch_id,id),
  add check (purchase_id is null or (transaction_type='expense' and category='Supplier purchase'
    and cheque_id is null and transfer_id is null and cash_day_id is null and not owner_withdrawal));
create index transaction_purchase on public.transactions(purchase_id) where purchase_id is not null;
update public.transactions t set purchase_id=s.id from public.supplier_purchases s where t.id=s.transaction_id;

-- Keep the authenticated mutation gateway, request receipts, branch RLS,
-- cash-day checks and all other commands in their existing paths.
alter function public.cashdesk_apply_command(jsonb) rename to cashdesk_apply_v9_command;
create function public.cashdesk_apply_command(command jsonb) returns void
language plpgsql security invoker set search_path='' as $$
declare
  p jsonb := command->'payload';
  op text := command->>'type';
  actor uuid := auth.uid();
  company uuid := public.cashdesk_company();
  entity uuid;
  branch uuid;
  day date;
  account public.accounts%rowtype;
  purchase public.supplier_purchases%rowtype;
  item jsonb;
  items jsonb := '[]'::jsonb;
  quantity numeric;
  free_qty numeric;
  billed boolean := false;
  unit_price bigint;
  total numeric := 0;
  ref text := nullif(btrim(p->>'reference'),'');
  vendor text := btrim(p->>'supplier');
  vendor_id uuid;
  remaining bigint;
  payment bigint;
  movement uuid;
  description text;
begin
  if actor is null or company is null then raise exception 'Workspace membership required'; end if;
  if op='addSupplier' then
    branch := (p->>'branchId')::uuid;
    if not public.cashdesk_branch_access(branch) then raise exception 'No access to this branch'; end if;
    if jsonb_typeof(p->'name') is distinct from 'string' or length(btrim(p->>'name')) not between 1 and 120 or
       jsonb_typeof(p->'contact') is distinct from 'string' or length(btrim(p->>'contact')) not between 1 and 120 then
      raise exception 'Enter supplier and sales rep names up to 120 characters';
    end if;
    perform 1 from public.branches where id=branch and company_id=company for update;
    if exists(select 1 from public.suppliers where company_id=company and branch_id=branch
        and lower(btrim(supplier_name))=lower(btrim(p->>'name'))) then
      raise exception 'This supplier is already registered';
    end if;
  end if;
  if op is null or op not in ('addSupplierPurchase','paySupplierPurchase') then
    perform public.cashdesk_apply_v9_command(command);
    return;
  end if;
  entity := (p->>'id')::uuid;
  if entity is null then raise exception 'Record ID required'; end if;
  day := (p->>'date')::date;
  if day is null or day>(now() at time zone 'Asia/Colombo')::date then raise exception 'Enter a date no later than today'; end if;

  if op='addSupplierPurchase' then
    branch := (p->>'branchId')::uuid;
    if not public.cashdesk_branch_access(branch) then raise exception 'No access to this branch'; end if;
    if jsonb_typeof(p->'paid') is distinct from 'boolean' then raise exception 'Choose a payment status'; end if;
    if jsonb_typeof(p->'items') is distinct from 'array' then raise exception 'Add at least one purchase item'; end if;
    if jsonb_array_length(p->'items') not between 1 and 50 then raise exception 'Add between 1 and 50 purchase items'; end if;
    for item in select value from jsonb_array_elements(p->'items') loop
      if jsonb_typeof(item->'name') is distinct from 'string' or length(btrim(item->>'name')) not between 1 and 160 then
        raise exception 'Enter an item name';
      end if;
      if jsonb_typeof(item->'quantity') is distinct from 'number' or
         (item ? 'freeQuantity' and jsonb_typeof(item->'freeQuantity') is distinct from 'number') then
        raise exception 'Enter numeric billed and free quantities';
      end if;
      quantity := (item->>'quantity')::numeric;
      free_qty := coalesce((item->>'freeQuantity')::numeric,0);
      if quantity not between 0 and 999999 or free_qty not between 0 and 999999 or quantity+free_qty=0
          or trunc(quantity,3)<>quantity or trunc(free_qty,3)<>free_qty then
        raise exception 'Enter a valid quantity with up to three decimal places';
      end if;
      unit_price := public.cashdesk_hr_int(item,'unitPrice');
      if quantity=0 and unit_price<>0 then raise exception 'Free-only items must have a zero price'; end if;
      billed := billed or quantity>0;
      items := items || jsonb_build_object('name',btrim(item->>'name'),'quantity',quantity,'freeQuantity',free_qty,'unitPrice',unit_price);
      total := total + round(quantity * unit_price);
    end loop;
    if total>999999999999 or (billed and total=0) then raise exception 'Enter a valid billed amount'; end if;
    if jsonb_typeof(p->'supplier') is distinct from 'string' then raise exception 'Enter a supplier name'; end if;
    if ref is not null and (jsonb_typeof(p->'reference')<>'string' or length(ref)>80) then raise exception 'Invalid delivery reference'; end if;
    if total=0 and ref is null then raise exception 'Enter a delivery reference for free stock'; end if;
    vendor_id := (p->>'supplierId')::uuid;
    -- Resolve a unique existing supplier without exposing the directory to staff.
    if vendor_id is null then
      select (array_agg(id))[1] into vendor_id from public.suppliers where company_id=company
        and branch_id=branch and lower(supplier_name)=lower(vendor) having count(*)=1;
      if vendor_id is not null then select supplier_name into vendor from public.suppliers where id=vendor_id; end if;
    end if;
    if vendor_id is not null and not exists(select 1 from public.suppliers where id=vendor_id and company_id=company
        and branch_id=branch and supplier_name=vendor) then raise exception 'Invalid purchase supplier'; end if;
    insert into public.supplier_purchases(id,company_id,branch_id,account_id,supplier,supplier_id,reference,due_date,purchase_date,items,total)
    values(entity,company,branch,(p->>'accountId')::uuid,vendor,vendor_id,ref,(p->>'dueDate')::date,day,items,total)
    on conflict (company_id,branch_id,lower(supplier),lower(reference)) where reference is not null do nothing
    returning * into purchase;
    if not found then raise exception 'This delivery reference already exists for this supplier'; end if;
    remaining := total;
    if p ? 'paidAmount' then
      if (p->>'paid')::boolean then raise exception 'Choose either full or partial payment'; end if;
      payment := public.cashdesk_hr_int(p,'paidAmount');
    elsif (p->>'paid')::boolean then
      payment := remaining;
    else
      insert into public.audit_logs(company_id,branch_id,actor_id,actor_name,action,entity_id)
      select company,branch,actor,name,op,entity from public.members where id=actor;
      return;
    end if;
  else
    -- Lock the invoice before recomputing the balance to serialize two payers.
    select * into purchase from public.supplier_purchases s where s.id=entity and s.company_id=company
      and public.cashdesk_branch_access(s.branch_id) for update;
    if not found then raise exception 'Purchase is unavailable'; end if;
    if purchase.transaction_id is not null then raise exception 'Purchase is already paid'; end if;
    if day<purchase.purchase_date then raise exception 'Payment date cannot be before the purchase date'; end if;
    select purchase.total-coalesce(sum(t.amount*100),0) into remaining from public.transactions t where t.purchase_id=entity;
    payment := case when p ? 'amount' then public.cashdesk_hr_int(p,'amount') else remaining end;
    if payment<remaining and nullif(command->>'requestId','') is null then raise exception 'Payment request ID required'; end if;
  end if;

  if purchase.total=0 then raise exception 'Free deliveries do not need payment'; end if;
  if payment<=0 or payment>remaining then raise exception 'Enter a positive payment within the outstanding amount'; end if;
  select * into account from public.accounts where id=(p->>'accountId')::uuid and company_id=company and branch_id=purchase.branch_id;
  if not found then raise exception 'Choose a payment account in your business'; end if;
  movement := case when payment=remaining then entity else gen_random_uuid() end;
  description := case when purchase.reference is null then purchase.supplier else
    left(purchase.reference||' · '||purchase.supplier||case when payment=remaining then ' · Paid' else ' · Partial' end,160) end;
  perform public.cashdesk_apply_cafe_command(jsonb_build_object('type','addTransaction','payload',
    jsonb_build_object('id',movement,'branchId',purchase.branch_id,'accountId',account.id,'date',day,
      'type','expense','amount',payment,'method',case when account.account_type='bank' then 'transfer' else 'cash' end,
      'category','Supplier purchase','description',description,'supplierId',purchase.supplier_id)));
  update public.transactions set purchase_id=entity,purchase_note=nullif(btrim(p->>'paymentNote'),'') where id=movement;
  update public.supplier_purchases set account_id=account.id,
    paid_date=case when payment=remaining then day end,
    transaction_id=case when payment=remaining then movement end where id=entity;
end $$;
revoke all on function public.cashdesk_apply_command(jsonb) from public,anon,authenticated,service_role;

create or replace function public.cashdesk_snapshot() returns jsonb language sql stable security invoker set search_path='' as $$
  select public.cashdesk_snapshot_base()||jsonb_build_object(
    'employment',case when public.cashdesk_role()='owner' then public.cashdesk_hr_snapshot() else jsonb_build_object('employees','[]'::jsonb,'attendance','[]'::jsonb,'payrolls','[]'::jsonb,'advances','[]'::jsonb,'payments','[]'::jsonb) end,
    'companyName',(select name from public.companies where id=public.cashdesk_company()),
    'transactions',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'type',transaction_type,'amount',(amount*100)::bigint,'category',category,'description',description,'date',transaction_date,'method',method,'supplierId',supplier_id,'chequeId',cheque_id,'transferId',transfer_id,'cashDayId',cash_day_id,'countKind',count_kind,'ownerWithdrawal',owner_withdrawal,'purchaseId',purchase_id,'paymentNote',purchase_note) order by transaction_date desc,id) from public.transactions),'[]'::jsonb),
    'transfers',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'fromAccountId',from_account_id,'toAccountId',to_account_id,'amount',(amount*100)::bigint,'date',transfer_date,'description',description) order by transfer_date desc) from public.bank_transfers),'[]'::jsonb),
    'personal',jsonb_build_object(
      'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'openingBalance',opening_balance) order by name,id) from public.personal_accounts where user_id=(select auth.uid())),'[]'::jsonb),
      'entries',coalesce((select jsonb_agg(jsonb_build_object('id',id,'accountId',account_id,'date',day,'kind',kind,'category',category,'description',description,'amount',amount,'businessTransactionId',business_transaction_id) order by day desc,id) from public.personal_entries where user_id=(select auth.uid())),'[]'::jsonb)),
    'purchases',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'supplier',supplier,'supplierId',supplier_id,'reference',reference,'dueDate',due_date,'date',purchase_date,'items',items,'paidDate',paid_date,'transactionId',transaction_id) order by purchase_date desc,id) from public.supplier_purchases),'[]'::jsonb),
    'cashDays',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'date',day_date,'opening',(opening_count*100)::bigint,'openingLedger',(opening_ledger*100)::bigint,'closing',(closing_count*100)::bigint,'expectedClosing',(expected_closing*100)::bigint,'notes',notes) order by day_date desc) from public.cash_days),'[]'::jsonb)
  )
$$;
create or replace function public.cashdesk_health() returns jsonb language sql stable security invoker set search_path='' as $$select jsonb_build_object('app','bb-cashdesk','schemaVersion',10)$$;
notify pgrst,'reload schema';
commit;
