begin;

alter table public.personal_entries
  add column withdrawal_id uuid,
  add constraint personal_expense_withdrawal_kind check (withdrawal_id is null or kind = 'expense'),
  add constraint personal_expense_withdrawal_fk foreign key (user_id, withdrawal_id)
    references public.personal_entries(user_id, id);

create index personal_expense_withdrawal_idx on public.personal_entries(user_id, withdrawal_id)
  where withdrawal_id is not null;

alter function public.cashdesk_apply_command(jsonb) rename to cashdesk_apply_cashbook_command;

create function public.cashdesk_apply_command(command jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  payload jsonb := command->'payload';
  actor uuid;
  expense public.personal_entries%rowtype;
  withdrawal public.personal_entries%rowtype;
  allocated numeric;
begin
  -- Reuse the personal expense permission and validation checks in the same transaction.
  perform public.cashdesk_apply_cashbook_command(command);
  if command->>'type' is distinct from 'addPersonalExpense' or payload->>'withdrawalId' is null then
    return;
  end if;

  actor := auth.uid();
  select * into strict expense from public.personal_entries
    where user_id = actor and id = (payload->>'id')::uuid;

  -- Serialize allocations to the same withdrawal before checking the amount left.
  select * into withdrawal from public.personal_entries
    where user_id = actor and id = (payload->>'withdrawalId')::uuid and kind = 'withdrawal'
    for no key update;
  if not found or withdrawal.account_id <> expense.account_id or expense.day < withdrawal.day then
    raise exception 'Choose a transfer to this personal account dated on or before the expense';
  end if;

  select coalesce(sum(amount), 0) into allocated from public.personal_entries
    where user_id = actor and withdrawal_id = withdrawal.id;
  if allocated + expense.amount > withdrawal.amount then
    raise exception 'Amount exceeds the money left from this transfer';
  end if;

  update public.personal_entries set withdrawal_id = withdrawal.id
    where user_id = actor and id = expense.id;
end $$;

revoke all on function public.cashdesk_apply_command(jsonb) from public, anon, authenticated, service_role;

create or replace function public.cashdesk_snapshot() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select public.cashdesk_snapshot_base()||jsonb_build_object(
    'employment',case when public.cashdesk_role()='owner' then public.cashdesk_hr_snapshot() else jsonb_build_object('employees','[]'::jsonb,'attendance','[]'::jsonb,'payrolls','[]'::jsonb,'advances','[]'::jsonb,'payments','[]'::jsonb) end,
    'companyName',(select name from public.companies where id=public.cashdesk_company()),
    'transactions',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'type',transaction_type,'amount',(amount*100)::bigint,'category',category,'description',description,'date',transaction_date,'method',method,'supplierId',supplier_id,'chequeId',cheque_id,'transferId',transfer_id,'cashDayId',cash_day_id,'countKind',count_kind,'ownerWithdrawal',owner_withdrawal) order by transaction_date desc,id) from public.transactions),'[]'::jsonb),
    'transfers',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'fromAccountId',from_account_id,'toAccountId',to_account_id,'amount',(amount*100)::bigint,'date',transfer_date,'description',description) order by transfer_date desc) from public.bank_transfers),'[]'::jsonb),
    'personal',jsonb_build_object(
      'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'openingBalance',opening_balance) order by name,id) from public.personal_accounts where user_id=(select auth.uid())),'[]'::jsonb),
      'entries',coalesce((select jsonb_agg(jsonb_build_object(
        'id',id,'accountId',account_id,'date',day,'kind',kind,'category',category,'description',description,
        'amount',amount,'businessTransactionId',business_transaction_id,'withdrawalId',withdrawal_id
      ) order by day desc,id) from public.personal_entries where user_id=(select auth.uid())),'[]'::jsonb)),
    'purchases',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'supplier',supplier,'date',purchase_date,'items',items,'paidDate',paid_date,'transactionId',transaction_id) order by purchase_date desc,id) from public.supplier_purchases),'[]'::jsonb),
    'cashDays',coalesce((select jsonb_agg(jsonb_build_object('id',id,'branchId',branch_id,'accountId',account_id,'date',day_date,'opening',(opening_count*100)::bigint,'openingLedger',(opening_ledger*100)::bigint,'closing',(closing_count*100)::bigint,'expectedClosing',(expected_closing*100)::bigint,'notes',notes) order by day_date desc) from public.cash_days),'[]'::jsonb)
  )
$$;

create or replace function public.cashdesk_health() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('app','bb-cashdesk','schemaVersion',10)
$$;

notify pgrst, 'reload schema';
commit;
