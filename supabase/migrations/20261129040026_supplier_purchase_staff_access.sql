begin;

create or replace function public.cashdesk_entry_context() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare company uuid := public.cashdesk_company();
begin
  if company is null or public.cashdesk_role() is distinct from 'staff' then
    raise exception 'Supplier entry membership required' using errcode='42501';
  end if;
  return jsonb_build_object(
    'role','staff',
    'user',(select jsonb_build_object('id',id,'name',name,'email',email,'role',role)
      from public.members where id=auth.uid()),
    'cafe',(select jsonb_build_object('id',id,'name',name) from public.companies where id=company),
    'branches',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id)
      from public.branches where company_id=company and public.cashdesk_branch_access(id)),'[]'::jsonb),
    -- Keep the response compatible with open tabs during rollout.
    'accounts',coalesce((select jsonb_agg(jsonb_build_object(
      'id',id,'branchId',branch_id,'name',name,'type',account_type,'bank','') order by name,id)
      from public.accounts where company_id=company and public.cashdesk_branch_access(branch_id)),'[]'::jsonb),
    'days','[]'::jsonb
  );
end $$;

create or replace function public.cashdesk_mutate(command jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  company uuid:=public.cashdesk_company(); actor uuid:=auth.uid(); request uuid;
  receipt public.operation_requests%rowtype; content jsonb:=command-'requestId';
begin
  if actor is null or company is null then raise exception 'Workspace membership required'; end if;
  if public.cashdesk_role()='staff' and command->>'type' is distinct from 'addSupplierPurchase' then
    raise exception 'Staff can only enter supplier purchases' using errcode='42501';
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

create or replace function public.cashdesk_health() returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('app','bb-cashdesk','schemaVersion',9)
$$;

notify pgrst,'reload schema';
commit;
