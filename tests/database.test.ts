import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile, readdir } from 'node:fs/promises'
import { addDays, today, validateSnapshot } from '../src/lib/domain'

const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const OWNER=id(1),STAFF=id(2),MANAGER=id(3),OUTSIDER=id(4),CO=id(10),OTHER=id(11),BR=id(20),BR2=id(21),FOREIGN=id(22),BANK=id(30),CASH=id(31),BANK2=id(32),FOREIGN_BANK=id(33)
let db:PGlite
async function login(user=OWNER){await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);await db.exec('set role authenticated')}
async function mutate(type:string,payload:Record<string,unknown>,requestId?:string){return db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify({type,payload,requestId})])}
async function snapshot(){const r=await db.query<{data:unknown}>('select public.cashdesk_snapshot() as data');return validateSnapshot(r.rows[0].data)}
const cheque=(overrides:Record<string,unknown>={})=>({id:crypto.randomUUID(),branchId:BR,accountId:BANK,number:'001100',type:'issued',payee:'Test supplier',supplierId:null,bank:'Test Bank',amount:125050,issueDate:today(),dueDate:addDays(today(),3),status:'issued',notes:'',...overrides})
const supplierPurchase=(overrides:Record<string,unknown>={})=>({id:crypto.randomUUID(),branchId:BR,accountId:BANK,supplier:'Mill',date:today(),paid:true,items:[{name:'Flour',quantity:1,unitPrice:10001}],...overrides})
const transaction=(overrides:Record<string,unknown>={})=>({id:crypto.randomUUID(),branchId:BR,accountId:BANK,type:'income',amount:10001,category:'Business sales',description:'Test sale',date:today(),method:'cash',supplierId:null,chequeId:null,...overrides})
beforeAll(async()=>{
  db=new PGlite()
  await db.exec(`create schema auth;create table auth.users(id uuid primary key,email text default 'member@example.com',email_confirmed_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create role anon;create role authenticated;create role service_role bypassrls;grant usage on schema auth,public to anon,authenticated,service_role;grant execute on function auth.uid() to authenticated,service_role;`)
  for(const name of (await readdir('supabase/migrations')).sort())await db.exec(await readFile('supabase/migrations/'+name,'utf8'))
},30000)
beforeEach(async()=>{
  await db.exec('reset role;truncate auth.users,public.companies cascade')
  await db.exec(`insert into auth.users values('${OWNER}'),('${STAFF}'),('${MANAGER}'),('${OUTSIDER}');insert into public.companies values('${CO}','Business'),('${OTHER}','Other company');insert into public.members values('${OWNER}','${CO}','Owner','owner@example.com','owner'),('${STAFF}','${CO}','Staff','staff@example.com','staff'),('${MANAGER}','${CO}','Manager','manager@example.com','manager'),('${OUTSIDER}','${OTHER}','Outsider','outsider@example.com','owner');insert into public.branches values('${BR}','${CO}','Business','Colombo'),('${BR2}','${CO}','Bakery','Production'),('${FOREIGN}','${OTHER}','Other','Elsewhere');insert into public.user_branch_access values('${CO}','${STAFF}','${BR}'),('${CO}','${MANAGER}','${BR}');insert into public.accounts values('${BANK}','${CO}','${BR}','Bank','bank','Commercial',100000),('${CASH}','${CO}','${BR}','Till','cash','',5000),('${BANK2}','${CO}','${BR2}','Bakery bank','bank','Sampath',2000),('${FOREIGN_BANK}','${OTHER}','${FOREIGN}','Foreign bank','bank','Test',3000);`)
  await login()
})
afterAll(async()=>{await db?.close()})
describe('PostgreSQL migrations, RLS, and audited RPCs',()=>{
  it('returns a schema-compatible owner snapshot',async()=>{const s=await snapshot();expect(s.branches).toHaveLength(2);expect(s.accounts).toHaveLength(3);expect(s.members).toHaveLength(3)})
  it('limits staff and managers to authorised branches',async()=>{await login(STAFF);const s=(await db.query<{data:{branches:{id:string}[];accounts:unknown[]}}>('select public.cashdesk_entry_context() as data')).rows[0].data;expect(s.branches.map(b=>b.id)).toEqual([BR]);expect(s.accounts).toHaveLength(2);await expect(mutate('addSupplierPurchase',supplierPurchase({branchId:BR2,accountId:BANK2}))).rejects.toThrow('No access');await login(MANAGER);expect((await snapshot()).branches).toHaveLength(1)})
  it('isolates companies, even when a record ID is known',async()=>{await login(OUTSIDER);expect((await snapshot()).accounts.map(a=>a.id)).toEqual([FOREIGN_BANK]);await expect(mutate('addTransaction',transaction())).rejects.toThrow('No access')})
  it('denies unauthenticated reads and RPC execution',async()=>{await db.exec('reset role;set role anon');await expect(db.query('select * from public.accounts')).rejects.toThrow('permission denied');await expect(db.query('select public.cashdesk_snapshot()')).rejects.toThrow('permission denied')})
  it('rejects direct writes even for workspace owners',async()=>{await expect(db.exec(`update public.accounts set opening_balance=999 where id='${BANK}'`)).rejects.toThrow('permission denied')})
  it('permits staff supplier purchases with exact decimal storage',async()=>{await login(STAFF);await mutate('addSupplierPurchase',supplierPurchase());await login();const s=await snapshot();expect(s.transactions[0].amount).toBe(10001);expect(s.audit[0].actor).toBe('Staff')})
  it('rejects fractional minor units and future actual transactions',async()=>{await expect(mutate('addTransaction',transaction({amount:100.25}))).rejects.toThrow('Invalid monetary');await expect(mutate('addTransaction',transaction({date:addDays(today(),1)}))).rejects.toThrow('future')})
  it('rejects cross-branch account substitution',async()=>{await expect(mutate('addTransaction',transaction({accountId:BANK2}))).rejects.toThrow('foreign key')})
  it('permits manager accounts but prevents staff account creation',async()=>{const a={id:crypto.randomUUID(),branchId:BR,name:'Savings',type:'bank',bank:'Test Bank',openingBalance:150000};await login(STAFF);await expect(mutate('addAccount',a)).rejects.toThrow('only enter supplier purchases');await login(MANAGER);await mutate('addAccount',a);expect((await snapshot()).accounts.find(x=>x.id===a.id)?.openingBalance).toBe(150000)})
  it('creates no movement on issue and exactly one on clearance',async()=>{const c=cheque();await mutate('addCheque',c);expect((await snapshot()).transactions).toHaveLength(0);await mutate('setChequeStatus',{id:c.id,status:'cleared',date:today()});let s=await snapshot();expect(s.transactions).toHaveLength(1);expect(s.transactions[0]).toMatchObject({amount:125050,type:'expense',chequeId:c.id});await expect(mutate('setChequeStatus',{id:c.id,status:'cleared',date:today()})).rejects.toThrow('transition');s=await snapshot();expect(s.transactions).toHaveLength(1);expect(s.audit).toHaveLength(2)})
  it('records received cheques as income',async()=>{const c=cheque({type:'received',status:'received'});await mutate('addCheque',c);await mutate('setChequeStatus',{id:c.id,status:'cleared',date:today()});expect((await snapshot()).transactions[0].type).toBe('income')})
  it('rolls back a clearance and its audit when the date is invalid',async()=>{const c=cheque();await mutate('addCheque',c);await expect(mutate('setChequeStatus',{id:c.id,status:'cleared',date:addDays(today(),1)})).rejects.toThrow('Clearance date');const s=await snapshot();expect(s.cheques[0].status).toBe('issued');expect(s.transactions).toHaveLength(0);expect(s.audit).toHaveLength(1)})
  it('requires a bank account and prevents duplicate cheque numbers',async()=>{await expect(mutate('addCheque',cheque({accountId:CASH}))).rejects.toThrow('bank account');await mutate('addCheque',cheque({number:'AbC'}));await expect(mutate('addCheque',cheque({number:'abc'}))).rejects.toThrow('duplicate key')})
  it('blocks forged cheque transactions',async()=>{await expect(mutate('addTransaction',transaction({method:'cheque'}))).rejects.toThrow('clearance')})
  it('requires re-presentation of returned cheques before clearing',async()=>{const c=cheque();await mutate('addCheque',c);await mutate('setChequeStatus',{id:c.id,status:'returned'});await expect(mutate('setChequeStatus',{id:c.id,status:'cleared',date:today()})).rejects.toThrow('transition');await mutate('setChequeStatus',{id:c.id,status:'presented'});await mutate('setChequeStatus',{id:c.id,status:'cleared',date:today()});expect((await snapshot()).transactions).toHaveLength(1)})
  it('enforces staff clearance limits on the server',async()=>{const c=cheque();await mutate('addCheque',c);await login(STAFF);await expect(mutate('setChequeStatus',{id:c.id,status:'cleared',date:today()})).rejects.toThrow('only enter supplier purchases')})
  it('preserves a last owner and restricts role management',async()=>{await expect(mutate('setMemberRole',{id:OWNER,role:'staff'})).rejects.toThrow('at least one owner');await login(MANAGER);await expect(mutate('setMemberRole',{id:STAFF,role:'owner'})).rejects.toThrow('Only the owner');await login();await mutate('setMemberRole',{id:MANAGER,role:'owner'});await mutate('setMemberRole',{id:OWNER,role:'manager'});expect((await snapshot()).members.find(m=>m.id===OWNER)?.role).toBe('manager')})
  it('keeps supplier purchase and payment history relational',async()=>{const supplier=crypto.randomUUID();await mutate('addSupplier',{id:supplier,branchId:BR,name:'Flour',contact:'Nimal',phone:'',email:'',terms:30});const invoice={id:crypto.randomUUID(),branchId:BR,supplierId:supplier,reference:'INV-1',amount:500000,date:today(),dueDate:addDays(today(),30)};await mutate('addInvoice',invoice);await expect(mutate('addInvoice',{...invoice,id:crypto.randomUUID()})).rejects.toThrow('duplicate key');await mutate('addTransaction',transaction({type:'expense',supplierId:supplier}));const s=await snapshot();expect(s.invoices).toHaveLength(1);expect(s.transactions[0].supplierId).toBe(supplier)})
})
describe('reminder scheduling and deduplication',()=>{
  async function prepare(){
    for(const days of [7,3,1,0,-1,2,9])await mutate('addCheque',cheque({number:`N${days+10}`,issueDate:addDays(today(),-10),dueDate:addDays(today(),days)}))
    await db.exec('reset role');await db.query('insert into public.reminder_settings values($1,true,$2,$3)',[CO,['owner@example.com'],'Cashflow <finance@example.com>']);await db.exec('set role service_role')
  }
  async function claim(){const r=await db.query<{data:{id:string;token:string;key:string;stage:string}[]}>('select public.claim_due_reminders() as data');return r.rows[0].data}
  it('claims only 7/3/1/due/overdue stages and never double claims',async()=>{await prepare();const first=await claim();expect(first.map(d=>d.stage).sort()).toEqual(['0-days','1-days','3-days','7-days','overdue'].map(s=>s==='0-days'?'due':s).sort());expect(await claim()).toHaveLength(0)})
  it('retains the provider idempotency key on retry and rejects stale completion tokens',async()=>{await prepare();const first=(await claim())[0];await db.query('update public.notification_deliveries set updated_at=now()-interval \'16 minutes\' where id=$1',[first.id]);const retry=(await claim())[0];expect(retry.key).toBe(first.key);expect(retry.token).not.toBe(first.token);await db.query('select public.finish_reminder($1,$2,true,$3,null)',[first.id,first.token,'provider-old']);expect((await db.query<{status:string}>('select status from public.notification_deliveries where id=$1',[first.id])).rows[0].status).toBe('sending');await db.query('select public.finish_reminder($1,$2,true,$3,null)',[retry.id,retry.token,'provider-new']);expect((await db.query<{status:string}>('select status from public.notification_deliveries where id=$1',[first.id])).rows[0].status).toBe('sent')})
  it('requires the service role to claim or complete deliveries',async()=>{await expect(db.query('select public.claim_due_reminders()')).rejects.toThrow('permission denied')})
})

describe('connected startup and safe financial retries',()=>{
  it('exposes only the schema version to anonymous health checks',async()=>{
    await db.exec('reset role;set role anon')
    const result=await db.query<{health:unknown}>('select public.cashdesk_health() as health')
    expect(result.rows[0].health).toEqual({app:'bb-cashdesk',schemaVersion:10})
    await expect(db.query('select public.cashdesk_workspace_state()')).rejects.toThrow('permission denied')
  })
  it('reports missing branch access separately from first-run setup',async()=>{
    expect((await db.query<{state:{status:string}}>('select public.cashdesk_workspace_state() as state')).rows[0].state.status).toBe('ready')
    await db.exec('reset role');await db.query('delete from public.user_branch_access where user_id=$1',[STAFF]);await login(STAFF)
    expect((await db.query<{state:{status:string}}>('select public.cashdesk_workspace_state() as state')).rows[0].state.status).toBe('branch_access_required')
  })
  it('creates a verified owner in a new private workspace and is safe to retry',async()=>{
    const uid=crypto.randomUUID();await db.exec('reset role');await db.query('insert into auth.users(id,email) values($1,$2)',[uid,'new-owner@example.com']);await login(uid)
    expect((await db.query<{state:{status:string}}>('select public.cashdesk_workspace_state() as state')).rows[0].state.status).toBe('setup_required')
    const args=['Owner Name','New Business','First branch','Colombo']
    await db.query('select public.cashdesk_create_workspace($1,$2,$3,$4)',args)
    const first=await snapshot();expect(first.members).toHaveLength(1);expect(first.members[0]).toMatchObject({id:uid,role:'owner',email:'new-owner@example.com'});expect(first.accounts).toHaveLength(3);expect(first.transactions).toHaveLength(0);expect(first.branches).toHaveLength(1)
    await db.query('select public.cashdesk_create_workspace($1,$2,$3,$4)',args)
    expect((await snapshot()).audit).toHaveLength(1)
    await login(OWNER);expect((await snapshot()).branches.map(b=>b.id)).not.toContain(first.branches[0].id)
  })
  it('does not let unverified users create a workspace or members claim ownership',async()=>{
    const uid=crypto.randomUUID();await db.exec('reset role');await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,null)',[uid,'unverified@example.com']);await login(uid)
    await expect(db.query("select public.cashdesk_create_workspace('Owner','Business','Branch','')")).rejects.toThrow('Verify your email')
    await login(STAFF);await expect(db.query("select public.cashdesk_create_workspace('Owner','Business','Branch','')")).rejects.toThrow('already belong')
  })
  it('returns the same successful result when a save response is lost',async()=>{
    const command={type:'addTransaction',requestId:crypto.randomUUID(),payload:transaction()}
    const save=()=>db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify(command)])
    await save();await save();const s=await snapshot();expect(s.transactions).toHaveLength(1);expect(s.audit).toHaveLength(1)
    await expect(db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify({...command,payload:{...command.payload,amount:99999}})])).rejects.toThrow('different details')
    expect((await snapshot()).transactions[0].amount).toBe(10001)
  })
  it('retries a clearance without creating a second bank movement or audit event',async()=>{
    const c=cheque();await mutate('addCheque',c)
    const command={type:'setChequeStatus',requestId:crypto.randomUUID(),payload:{id:c.id,status:'cleared',date:today()}}
    await db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify(command)]);await db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify(command)])
    const s=await snapshot();expect(s.transactions).toHaveLength(1);expect(s.audit).toHaveLength(2)
    await expect(db.query('select public.cashdesk_apply_command($1::jsonb)',[JSON.stringify(command)])).rejects.toThrow('permission denied')
    await expect(db.query('select * from public.operation_requests')).rejects.toThrow('permission denied')
  })
})

describe('owner reminder preferences',()=>{
  it('saves preferences and audits the change for the current company only',async()=>{
    await db.query('select public.cashdesk_update_reminder_settings($1,$2,$3)',[true,['owner@example.com'],'Business <finance@example.com>'])
    const settings=await db.query<{company_id:string;enabled:boolean;recipients:string[]}>('select company_id,enabled,recipients from public.reminder_settings')
    expect(settings.rows).toEqual([{company_id:CO,enabled:true,recipients:['owner@example.com']}])
    expect((await snapshot()).audit[0].action).toBe('reminderSettingsUpdated')
    await login(OUTSIDER);expect((await db.query('select * from public.reminder_settings')).rows).toHaveLength(0)
  })
  it('rejects staff/manager changes and invalid recipients',async()=>{
    await login(MANAGER);await expect(db.query('select public.cashdesk_update_reminder_settings($1,$2,$3)',[true,['owner@example.com'],'Business <finance@example.com>'])).rejects.toThrow('Only the owner')
    await login();await expect(db.query('select public.cashdesk_update_reminder_settings($1,$2,$3)',[true,['invalid-address'],'Business <finance@example.com>'])).rejects.toThrow('valid email')
  })
})

describe('business opening, closing, bank and safe',()=>{
  const call=(command:unknown)=>db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify(command)])
  const openCash=async()=>{const id=crypto.randomUUID();await call({type:'openDay',requestId:id,payload:{id,branchId:BR,accountId:CASH,date:today(),opening:500000,notes:''}});return id}
  it('opens and closes actual cash with a separate counted difference',async()=>{
    const day=await openCash()
    await mutate('addTransaction',transaction({accountId:CASH,amount:100000}))
    await mutate('addTransaction',transaction({accountId:CASH,type:'expense',amount:50000}))
    const safe=crypto.randomUUID();await mutate('addAccount',{id:safe,branchId:BR,name:'Personal safe',type:'safe',bank:'',openingBalance:0})
    for(const [account,amount] of [[BANK,150000],[safe,50000]] as const){const id=crypto.randomUUID();const command={type:'transfer',requestId:id,payload:{id,branchId:BR,fromAccountId:CASH,toAccountId:account,amount,date:today(),description:'Move business money'}};await call(command);await call(command)}
    let s=await snapshot();expect(s.transfers).toHaveLength(2);expect(s.transactions.filter(t=>t.transferId)).toHaveLength(4)
    const requestId=crypto.randomUUID(),command={type:'closeDay',requestId,payload:{id:day,closing:345000,notes:'Missing change'}};await call(command);await call(command)
    s=await snapshot();expect(s.cashDays[0]).toMatchObject({opening:500000,expectedClosing:350000,closing:345000})
    expect(s.transactions.filter(t=>t.cashDayId===day)).toHaveLength(1)
    await expect(mutate('addTransaction',transaction({accountId:CASH}))).rejects.toThrow('Closed days')
  })
  it('rejects cash entry before opening and transferring more than available',async()=>{
    await expect(mutate('addTransaction',transaction({accountId:CASH}))).rejects.toThrow('Open the cash day')
    await openCash();const id=crypto.randomUUID();await expect(call({type:'transfer',requestId:id,payload:{id,branchId:BR,fromAccountId:CASH,toAccountId:BANK,amount:500001,date:today(),description:'Deposit'}})).rejects.toThrow('not enough money')
    expect((await snapshot()).transfers).toHaveLength(0)
  })
})

describe('starting a business with existing money',()=>{
  it('records starting bank and safe balances and first drawer cash without inventing sales',async()=>{
    const uid=crypto.randomUUID();await db.exec('reset role');await db.query('insert into auth.users(id,email) values($1,$2)',[uid,'cafe-owner@example.com']);await login(uid)
    await db.query('select public.cashdesk_create_workspace($1,$2,$3,$4,$5,$6,$7)',['Business Owner','Your business','My business','','Commercial Bank',5100000,1200000])
    let s=await snapshot();expect(s.accounts.find(a=>a.type==='bank')?.openingBalance).toBe(5100000);expect(s.accounts.find(a=>a.type==='safe')?.openingBalance).toBe(1200000)
    const cash=s.accounts.find(a=>a.type==='cash')!,id=crypto.randomUUID()
    await db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify({type:'openDay',requestId:id,payload:{id,branchId:cash.branchId,accountId:cash.id,date:today(),opening:500000,notes:''}})])
    s=await snapshot();expect(s.accounts.find(a=>a.type==='cash')?.openingBalance).toBe(500000);expect(s.cashDays[0].opening).toBe(500000);expect(s.transactions).toHaveLength(0)
  })
})

describe('staff privacy and invitations',()=>{
  const NEW=id(99)
  const rpc=async(name:string,args:unknown[]=[])=> (await db.query<{data:any}>(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as data`,args)).rows[0].data
  const prepare=()=>rpc('cashdesk_prepare_invitation',['  NEW@Example.com ','New teammate',BR])
  async function newUser(verified=true){await db.exec('reset role');await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,$3)',[NEW,'new@example.com',verified?new Date().toISOString():null]);await login(NEW)}
  it('denies snapshots, raw financial reads and privileged helpers to staff',async()=>{
    await mutate('addTransaction',transaction())
    await mutate('openDay',{id:crypto.randomUUID(),branchId:BR,accountId:CASH,date:today(),opening:500000,notes:''})
    await login(STAFF)
    for(const name of ['cashdesk_snapshot','cashdesk_snapshot_base','cashdesk_people','cashdesk_hr_snapshot'])await expect(rpc(name)).rejects.toThrow()
    for(const table of ['accounts','transactions','cheques','suppliers','supplier_invoices','cash_days','bank_transfers','cheque_events','audit_logs','supplier_purchases','personal_entries','employees'])expect((await db.query(`select * from public.${table}`)).rows).toHaveLength(0)
    expect((await db.query('select id from public.members')).rows).toEqual([{id:STAFF}])
    await expect(rpc('cashdesk_balance_at',[CASH,today()])).rejects.toThrow('permission denied')
    for(const helper of ['cashdesk_apply_command','cashdesk_apply_cafe_command','cashdesk_apply_legacy_command']){
      await expect(rpc(helper,[{type:'addTransaction',payload:transaction()}])).rejects.toThrow('permission denied')
    }
    await expect(db.query('select * from public.staff_invitations')).rejects.toThrow('permission denied')
    const ctx=await rpc('cashdesk_entry_context');expect(ctx.user.id).toBe(STAFF);expect(ctx.accounts).toHaveLength(2)
    expect(JSON.stringify(ctx)).not.toMatch(/openingBalance|opening_count|closing_count|expected|amount|transactions|audit|invoices|cheques|members/)
    expect(ctx.accounts.map((a:{id:string})=>a.id).sort()).toEqual([BANK,CASH].sort())
    expect(ctx.days).toEqual([]);expect(ctx.accounts.every((a:{bank:string})=>a.bank==='')).toBe(true)
  })
  it('allows paid and unpaid purchase entry and retries once, with branch and account checks',async()=>{
    const paid=supplierPurchase(),unpaid=supplierPurchase({paid:false})
    await login(STAFF)
    await mutate('addSupplierPurchase',paid);await mutate('addSupplierPurchase',paid)
    await mutate('addSupplierPurchase',unpaid)
    await expect(mutate('addSupplierPurchase',supplierPurchase({accountId:FOREIGN_BANK}))).rejects.toThrow('foreign key')
    await expect(mutate('paySupplierPurchase',{id:unpaid.id,accountId:BANK,date:today()})).rejects.toThrow('only enter supplier purchases')
    expect((await db.query('select * from public.supplier_purchases')).rows).toHaveLength(0)
    await login()
    const s=await snapshot()
    expect(s.purchases).toHaveLength(2)
    expect(s.purchases.find(p=>p.id===unpaid.id)?.transactionId).toBeNull()
    expect(s.transactions).toEqual([expect.objectContaining({id:paid.id,amount:10001,type:'expense',category:'Supplier purchase'})])
    expect(s.audit.every(a=>a.actor==='Staff')).toBe(true)
  })
  it('denies other entry actions, administrative commands, and owner endpoints to staff',async()=>{
    await login(STAFF)
    for(const type of ['addTransaction','addCheque','transfer','openDay','closeDay','paySupplierPurchase',
      'addPersonalAccount','addPersonalExpense','addOwnerWithdrawal','saveEmployee','setAttendance','approvePayroll',
      'voidPayroll','payPayroll','addAdvance','removeMember','setMemberRole','addAccount','addSupplier','addInvoice','setChequeStatus'])await expect(mutate(type,{})).rejects.toThrow('only enter supplier purchases')
    await expect(prepare()).rejects.toThrow('owner');await expect(rpc('cashdesk_revoke_invitation',[NEW])).rejects.toThrow('Owner')
    await expect(rpc('cashdesk_create_workspace',['Staff','Other business','Business'])).rejects.toThrow('already belong')
    await login(MANAGER);await expect(prepare()).rejects.toThrow('owner')
  })
  it('prepares and reuses a normalized invitation and lets only its verified recipient join as staff',async()=>{
    const invite=await prepare();expect(invite.email).toBe('new@example.com');expect((await prepare()).id).toBe(invite.id)
    await login(OUTSIDER);await expect(rpc('cashdesk_accept_invitation',[invite.id])).rejects.toThrow('not found')
    await newUser(false);await expect(rpc('cashdesk_accept_invitation',[invite.id])).rejects.toThrow('Verify')
    await db.exec('reset role');await db.query('update auth.users set email_confirmed_at=now() where id=$1',[NEW]);await login(NEW)
    expect((await rpc('cashdesk_workspace_state')).status).toBe('invitation_pending')
    await expect(rpc('cashdesk_create_workspace',['New','Wrong business','Business'])).rejects.toThrow('Accept or decline')
    await rpc('cashdesk_accept_invitation',[invite.id]);await rpc('cashdesk_accept_invitation',[invite.id])
    expect(await rpc('cashdesk_workspace_state')).toEqual({status:'ready',role:'staff'})
    const ctx=await rpc('cashdesk_entry_context');expect(ctx.cafe.id).toBe(CO);expect(ctx.user.role).toBe('staff');expect(ctx.branches.map((b:{id:string})=>b.id)).toEqual([BR]);await expect(snapshot()).rejects.toThrow('Financial')
    await login();expect((await snapshot()).members.find(m=>m.id===NEW)?.role).toBe('staff')
  })
  it('revokes and expires invitations without granting membership',async()=>{
    const invitation=await prepare();await rpc('cashdesk_revoke_invitation',[invitation.id]);await newUser();await expect(rpc('cashdesk_accept_invitation',[invitation.id])).rejects.toThrow('no longer active')
    await login();const fresh=await prepare();await db.exec('reset role');await db.query("update public.staff_invitations set expires_at=now()-interval '1 day' where id=$1",[fresh.id]);await login(NEW);await expect(rpc('cashdesk_accept_invitation',[fresh.id])).rejects.toThrow('no longer active');expect((await rpc('cashdesk_workspace_state')).status).toBe('setup_required')
  })
  it('keeps roster isolated and prevents reassignment of an existing member',async()=>{
    await expect(rpc('cashdesk_prepare_invitation',['other@example.com','Other',FOREIGN])).rejects.toThrow('your business')
    const invite=await rpc('cashdesk_prepare_invitation',['member@example.com','Existing user',BR]);await login(OUTSIDER);await expect(rpc('cashdesk_accept_invitation',[invite.id])).rejects.toThrow('already belongs');expect((await rpc('cashdesk_people')).members).toHaveLength(1)
    await login();expect((await rpc('cashdesk_people')).members).toHaveLength(3)
  })
  it('allows declining an invitation and reserves delivery completion for the service role',async()=>{
    const invite=await prepare();await expect(rpc('cashdesk_finish_invitation',[invite.id,OWNER,'sent'])).rejects.toThrow('permission denied')
    await newUser();await rpc('cashdesk_decline_invitation',[invite.id]);expect((await rpc('cashdesk_workspace_state')).status).toBe('setup_required')
  })
})

describe('owner removal of business access',()=>{
  async function state(){return (await db.query<{data:any}>('select public.cashdesk_workspace_state() as data')).rows[0].data}
  it('removes a member once while keeping their entries, cheque events and audit history',async()=>{
    const legacyCheque=cheque()
    await mutate('addCheque',legacyCheque)
    await db.exec('reset role')
    await db.query('update public.cheque_events set actor_id=$1 where cheque_id=$2',[STAFF,legacyCheque.id])
    await login(STAFF);await mutate('addSupplierPurchase',supplierPurchase());await login()
    const before=await snapshot(),command={type:'removeMember',requestId:crypto.randomUUID(),payload:{id:STAFF}}
    await db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify(command)])
    await db.query('select public.cashdesk_mutate($1::jsonb)',[JSON.stringify(command)])
    const after=await snapshot()
    expect(after.members.map(m=>m.id)).not.toContain(STAFF)
    expect(after.transactions).toEqual(before.transactions);expect(after.cheques).toEqual(before.cheques)
    expect(after.purchases).toEqual(before.purchases)
    expect(after.audit.filter(a=>a.action==='removeMember')).toHaveLength(1)
    expect(after.audit.some(a=>a.actor==='Staff')).toBe(true)
    await db.exec('reset role')
    expect((await db.query<{removed_at:string}>('select removed_at from public.members where id=$1',[STAFF])).rows[0].removed_at).toBeTruthy()
    expect((await db.query('select * from public.cheque_events where actor_id=$1',[STAFF])).rows).toHaveLength(1)
    expect((await db.query('select * from public.user_branch_access where user_id=$1',[STAFF])).rows).toHaveLength(0)
  })
  it('allows only the same-business owner to remove users and forbids direct writes',async()=>{
    await login(STAFF);await expect(mutate('removeMember',{id:MANAGER})).rejects.toThrow('only enter supplier purchases')
    await login(MANAGER);await expect(mutate('removeMember',{id:STAFF})).rejects.toThrow('owner')
    await login(OUTSIDER);await expect(mutate('removeMember',{id:STAFF})).rejects.toThrow('not found')
    await login();await expect(db.query('select public.cashdesk_remove_member($1)',[STAFF])).rejects.toThrow('permission denied')
    await expect(db.query('update public.members set removed_at=now() where id=$1',[STAFF])).rejects.toThrow('permission denied')
    await db.exec('reset role;set role anon');await expect(mutate('removeMember',{id:STAFF})).rejects.toThrow('permission denied')
  })
  it('protects self access and the last active owner after another owner is removed',async()=>{
    await expect(mutate('removeMember',{id:OWNER})).rejects.toThrow('own access')
    await mutate('setMemberRole',{id:MANAGER,role:'owner'})
    await mutate('removeMember',{id:MANAGER})
    await expect(mutate('setMemberRole',{id:OWNER,role:'staff'})).rejects.toThrow('at least one owner')
    await expect(mutate('setMemberRole',{id:MANAGER,role:'owner'})).rejects.toThrow('not found')
    expect((await snapshot()).members.filter(m=>m.role==='owner')).toHaveLength(1)
  })
  it('denies an existing removed session all business reads, writes and setup',async()=>{
    await mutate('removeMember',{id:STAFF});await login(STAFF)
    expect(await state()).toEqual({status:'access_removed'})
    for(const table of ['companies','branches','members','accounts','transactions','cheques','audit_logs'])expect((await db.query(`select * from public.${table}`)).rows).toHaveLength(0)
    for(const rpc of ['cashdesk_snapshot','cashdesk_entry_context','cashdesk_people'])await expect(db.query(`select public.${rpc}()`)).rejects.toThrow()
    expect((await db.query<{company:null;role:null}>('select public.cashdesk_company() as company,public.cashdesk_role() as role')).rows[0]).toEqual({company:null,role:null})
    await expect(mutate('addTransaction',transaction())).rejects.toThrow('membership required')
    await expect(mutate('removeMember',{id:OWNER})).rejects.toThrow('membership required')
    await expect(db.query("select public.cashdesk_create_workspace('Removed','Other business','Main')")).rejects.toThrow('removed')
  })
  it('revokes pending invitations using both the profile and current verified email',async()=>{
    await db.exec('reset role');await db.query('update auth.users set email=$1 where id=$2',['changed@example.com',STAFF]);await login()
    const invitation=(await db.query<{data:{id:string}}>('select public.cashdesk_prepare_invitation($1,$2,$3) as data',['changed@example.com','Staff new email',BR])).rows[0].data
    await mutate('removeMember',{id:STAFF});await login(STAFF)
    expect(await state()).toEqual({status:'access_removed'})
    await expect(db.query('select public.cashdesk_accept_invitation($1)',[invitation.id])).rejects.toThrow('no longer active')
  })
  it('restores a removed owner only through a fresh invitation as limited staff',async()=>{
    await mutate('setMemberRole',{id:MANAGER,role:'owner'})
    await login(MANAGER)
    const oldInvite=(await db.query<{data:{id:string}}>('select public.cashdesk_prepare_invitation($1,$2,$3) as data',['future@example.com','Future staff',BR])).rows[0].data
    await login();await mutate('removeMember',{id:MANAGER})
    await db.exec('reset role');await db.query('update auth.users set email=$1 where id=$2',['manager@example.com',MANAGER]);await login()
    const invite=(await db.query<{data:{id:string}}>('select public.cashdesk_prepare_invitation($1,$2,$3) as data',['manager@example.com','Returning teammate',BR2])).rows[0].data
    await login(MANAGER);expect((await state()).status).toBe('invitation_pending')
    await db.query('select public.cashdesk_accept_invitation($1)',[invite.id])
    expect(await state()).toEqual({status:'ready',role:'staff'})
    const context=(await db.query<{data:{branches:{id:string}[]}}>('select public.cashdesk_entry_context() as data')).rows[0].data
    expect(context.branches.map(b=>b.id)).toEqual([BR2]);await expect(snapshot()).rejects.toThrow('Financial')
    await db.exec('reset role')
    expect((await db.query<{status:string}>('select status from public.staff_invitations where id=$1',[oldInvite.id])).rows[0].status).toBe('revoked')
  })
  it('does not let a removed account be reassigned into another company',async()=>{
    await mutate('removeMember',{id:STAFF});await db.exec('reset role');await db.query('update auth.users set email=$1 where id=$2',['staff@example.com',STAFF]);await login(OUTSIDER)
    const invite=(await db.query<{data:{id:string}}>('select public.cashdesk_prepare_invitation($1,$2,$3) as data',['staff@example.com','Staff',FOREIGN])).rows[0].data
    await login(STAFF);expect(await state()).toEqual({status:'access_removed'})
    await expect(db.query('select public.cashdesk_accept_invitation($1)',[invite.id])).rejects.toThrow('already belongs')
    await login(OUTSIDER);expect((await snapshot()).members).toHaveLength(1)
  })
  it('returns each owner’s actual business name with the financial snapshot',async()=>{
    expect((await snapshot()).companyName).toBe('Business')
    await login(OUTSIDER);expect((await snapshot()).companyName).toBe('Other company')
  })
})


describe('removal and reminder recipients',()=>{
  it('stops matching reminder emails while keeping other recipients and delivery history',async()=>{
    await db.exec('reset role');await db.query('update auth.users set email=$1 where id=$2',['changed@example.com',STAFF]);await login()
    await db.query('select public.cashdesk_update_reminder_settings(true,$1,$2)',[['STAFF@example.com','changed@example.com','owner@example.com'],'Cashflow <reports@example.com>'])
    await mutate('removeMember',{id:STAFF})
    const settings=(await db.query<{recipients:string[];enabled:boolean}>('select recipients,enabled from public.reminder_settings')).rows[0]
    expect(settings.recipients).toEqual(['owner@example.com']);expect(settings.enabled).toBe(true)
  })
})

describe('owner employee attendance and payroll',()=>{
 const period=()=>today().slice(0,7)+'-01'
 const employee=()=>({id:crypto.randomUUID(),branchId:BR,name:'Cashier employee',phone:'0771234567',joined:'2026-01-01',active:true,payType:'monthly' as const,rate:5000000,allowance:0,workingDays:26,leaveAllowance:14,epfEnabled:true,etfEnabled:true,employeeRate:800,employerRate:1200,etfRate:300})
 const input=(employeeId:string)=>({id:crypto.randomUUID(),employeeId,month:period(),workingDays:26,scheduledDays:26,allowance:0,eligible:5000000,advance:0,other:0,note:''})
 async function approve(p:ReturnType<typeof input>){const {calculatePayroll}=await import('../src/lib/employment'),s=await snapshot(),e=s.employment.employees.find(e=>e.id===p.employeeId)!;await mutate('approvePayroll',{...p,expected:calculatePayroll(s.employment,e,p)})}
 it('stores employee records independently of logins and restricts payroll data to the owner',async()=>{
  const e=employee();await mutate('saveEmployee',e);expect((await snapshot()).employment.employees[0].name).toBe(e.name);expect((await snapshot()).members).toHaveLength(3)
  for(const actor of [MANAGER,STAFF,OUTSIDER]){await login(actor);for(const table of ['employees','employee_attendance','employee_attendance_changes','employee_payrolls','employee_advances','employee_payments'])expect((await db.query(`select * from public.${table}`)).rows).toHaveLength(0);if(actor===OUTSIDER)expect((await db.query<{data:{employees:unknown[]}}>('select public.cashdesk_hr_snapshot() as data')).rows[0].data.employees).toHaveLength(0);else await expect(db.query('select public.cashdesk_hr_snapshot()')).rejects.toThrow('owner');await expect(mutate('saveEmployee',e)).rejects.toThrow()}
  await login(MANAGER);expect((await snapshot()).employment.employees).toHaveLength(0)
  await login();await expect(db.query('update public.employees set payload=$1 where id=$2',[JSON.stringify({...e,rate:0}),e.id])).rejects.toThrow('permission denied')
  await expect(db.query('select public.cashdesk_apply_hr_command($1)',[JSON.stringify({type:'saveEmployee',payload:e})])).rejects.toThrow('permission denied')
 })
 it('approves the 50,000 example without moving money and records all three payments exactly once',async()=>{
  const e=employee();await mutate('saveEmployee',e);const p=input(e.id);await approve(p)
  let s=await snapshot();expect(s.transactions).toHaveLength(0);expect(s.employment.payrolls[0].calculation).toMatchObject({employeeEpf:400000,employerEpf:600000,etf:150000,net:4600000,cost:5750000})
  for(const [kind,amount] of [['salary',4600000],['epf',1000000],['etf',150000]] as const){const id=crypto.randomUUID(),command={type:'payPayroll',requestId:id,payload:{id,payrollId:p.id,kind,amount,date:today(),accountId:BANK,note:''}};await db.query('select public.cashdesk_mutate($1)',[JSON.stringify(command)]);await db.query('select public.cashdesk_mutate($1)',[JSON.stringify(command)])}
  s=await snapshot();expect(s.employment.payments).toHaveLength(3);expect(s.transactions.reduce((n,t)=>n+t.amount,0)).toBe(5750000)
  await expect(mutate('payPayroll',{id:crypto.randomUUID(),payrollId:p.id,kind:'salary',amount:1,date:today(),accountId:BANK,note:''})).rejects.toThrow('outstanding')
  expect((await snapshot()).transactions).toHaveLength(3)
 })
 it('recomputes attendance, half days, leave and editable contribution bases on the server',async()=>{
  const month=addDays(period(),-1).slice(0,7)+'-01'
  const e={...employee(),joined:month,rate:2600000};await mutate('saveEmployee',e)
  for(const [offset,status] of [[0,'present'],[1,'paid_leave'],[2,'unpaid_leave'],[3,'absent'],[4,'half_day']] as const){
   const date=addDays(month,offset)
   await mutate('setAttendance',{id:crypto.randomUUID(),employeeId:e.id,from:date,to:date,status,note:'Reviewed'})
  }
  const p={...input(e.id),month,eligible:2300000,allowance:100000};await approve(p)
  const run=(await snapshot()).employment.payrolls[0];expect(run.calculation).toMatchObject({paidUnits:2.5,unpaidUnits:2.5,gross:2450000,eligible:2300000,employeeEpf:184000,employerEpf:276000,etf:69000,net:2266000})
  expect(run.attendance).toHaveLength(5)
  await expect(mutate('setAttendance',{id:crypto.randomUUID(),employeeId:e.id,from:month,to:month,status:'absent',note:''})).rejects.toThrow('locked')
  await mutate('voidPayroll',{id:p.id,reason:'Attendance correction'});await mutate('setAttendance',{id:crypto.randomUUID(),employeeId:e.id,from:month,to:month,status:'off',note:'Corrected rest day'})
  expect((await snapshot()).employment.payrolls[0].attendance.find(a=>a.date===month)?.status).toBe('present')
 })
 it('rejects client-forged or stale calculations without approving payroll',async()=>{
  const e=employee();await mutate('saveEmployee',e);const p=input(e.id),{calculatePayroll}=await import('../src/lib/employment'),s=await snapshot(),expected=calculatePayroll(s.employment,e,p)
  await expect(mutate('approvePayroll',{...p,expected:{...expected,net:999999}})).rejects.toThrow('calculation changed')
  await mutate('saveEmployee',{...e,rate:6000000});await expect(mutate('approvePayroll',{...p,expected})).rejects.toThrow('calculation changed')
  expect((await snapshot()).employment.payrolls).toHaveLength(0)
 })
 it('deducts recorded advances only once and preserves paid payroll and employee history',async()=>{
  const e=employee();await mutate('saveEmployee',e);await mutate('addAdvance',{id:crypto.randomUUID(),employeeId:e.id,amount:10000,date:today(),accountId:BANK,note:'Advance paid'})
  const p={...input(e.id),advance:10000};await approve(p)
  let s=await snapshot();expect(s.employment.payrolls[0].calculation.net).toBe(4590000)
  await mutate('payPayroll',{id:crypto.randomUUID(),payrollId:p.id,kind:'salary',amount:10000,date:today(),accountId:BANK,note:'Partial payment'})
  await expect(mutate('voidPayroll',{id:p.id,reason:'Correction'})).rejects.toThrow('Paid payroll')
  await mutate('saveEmployee',{...e,name:'Renamed employee',active:false})
  s=await snapshot();expect(s.employment.payrolls[0].employeeName).toBe('Cashier employee');expect(s.employment.advances).toHaveLength(1);expect(s.employment.payments).toHaveLength(1)
  await expect(mutate('setAttendance',{id:crypto.randomUUID(),employeeId:e.id,from:today(),to:today(),status:'present',note:''})).rejects.toThrow('Activate')
 })
 it('rolls back payment records when cash-day, funds or account ownership validation fails',async()=>{
  const e=employee();await mutate('saveEmployee',e);const p=input(e.id);await approve(p)
  const pay={id:crypto.randomUUID(),payrollId:p.id,kind:'salary',amount:10000,date:today(),accountId:CASH,note:''}
  await expect(mutate('payPayroll',pay)).rejects.toThrow('Open the cash day')
  expect((await snapshot()).employment.payments).toHaveLength(0);expect((await snapshot()).transactions).toHaveLength(0)
  await expect(mutate('payPayroll',{...pay,accountId:FOREIGN_BANK})).rejects.toThrow('employee')
  await mutate('openDay',{id:crypto.randomUUID(),branchId:BR,accountId:CASH,date:today(),opening:5000,notes:'Physical opening count'})
  await expect(mutate('payPayroll',pay)).rejects.toThrow('not enough money')
  await mutate('payPayroll',{...pay,amount:2000})
  expect((await snapshot()).employment.payments[0].amount).toBe(2000)
 })
 it('protects future attendance and duplicate periods while carrying later advances forward',async()=>{
  const e=employee();await mutate('saveEmployee',e)
  const mark={id:crypto.randomUUID(),employeeId:e.id,from:addDays(today(),1),to:addDays(today(),1),status:'present',note:''}
  await expect(mutate('setAttendance',mark)).rejects.toThrow('future')
  await mutate('setAttendance',{...mark,status:'paid_leave'})
  await mutate('setAttendance',{...mark,id:crypto.randomUUID(),status:'clear',note:'Cancelled planned leave'})
  const p=input(e.id);await approve(p);await expect(approve({...p,id:crypto.randomUUID()})).rejects.toThrow('duplicate key')
  await mutate('addAdvance',{id:crypto.randomUUID(),employeeId:e.id,amount:100,date:today(),accountId:BANK,note:'Carry forward'})
  expect((await snapshot()).employment.payrolls[0].calculation.advance).toBe(0);expect((await snapshot()).employment.advances).toHaveLength(1)
 })
})

it('logs attendance corrections privately and requires a correction note',async()=>{
 const e={id:crypto.randomUUID(),branchId:BR,name:'Attendance employee',phone:'',joined:'2026-01-01',active:true,payType:'monthly',rate:5000000,allowance:0,workingDays:26,leaveAllowance:0,epfEnabled:false,etfEnabled:false,employeeRate:800,employerRate:1200,etfRate:300}
 await mutate('saveEmployee',e)
 const id=crypto.randomUUID(),mark={id,employeeId:e.id,from:today(),to:today(),status:'present',note:''},command={type:'setAttendance',requestId:id,payload:mark}
 await db.query('select public.cashdesk_mutate($1)',[JSON.stringify(command)]);await db.query('select public.cashdesk_mutate($1)',[JSON.stringify(command)])
 await expect(mutate('setAttendance',{...mark,id:crypto.randomUUID(),status:'absent'})).rejects.toThrow('correction')
 await mutate('setAttendance',{...mark,id:crypto.randomUUID(),status:'absent',note:'Corrected after checking the roster'})
 const hr=(await snapshot()).employment;expect(hr.changes).toHaveLength(2);expect(hr.changes[0].before[0].status).toBe('present');expect(hr.changes[0].after[0].status).toBe('absent')
 await login(MANAGER);expect((await db.query('select * from public.employee_attendance_changes')).rows).toHaveLength(0)
})

describe('private cashbooks and itemized supplier purchases',()=>{
  it('isolates personal data even between owners and links a withdrawal without adding an operating expense',async()=>{
    const accountId=crypto.randomUUID(), expenseId=crypto.randomUUID(), withdrawalId=crypto.randomUUID()
    await mutate('addPersonalAccount',{id:accountId,name:'Private wallet',openingBalance:15000})
    await mutate('addPersonalExpense',{id:expenseId,accountId,date:today(),category:'Groceries',description:'Private note',amount:1000})
    const withdrawal={id:withdrawalId,accountId,businessAccountId:BANK,branchId:BR,date:today(),amount:5000}
    await mutate('addOwnerWithdrawal',withdrawal)
    await mutate('addOwnerWithdrawal',withdrawal)
    const s=await snapshot()
    expect(s.personal.entries).toHaveLength(2)
    const link=s.personal.entries.find(e=>e.id===withdrawalId)!
    expect(s.transactions).toEqual([expect.objectContaining({id:link.businessTransactionId,amount:5000,ownerWithdrawal:true})])
    const {balance,isOperating}=await import('../src/lib/domain')
    const {personalMonthlyReport}=await import('../src/lib/cashbooks')
    expect(s.transactions.filter(isOperating)).toHaveLength(0)
    expect(balance(s.accounts.find(a=>a.id===BANK)!,s.transactions)).toBe(9995000)
    expect(personalMonthlyReport(s.personal,today().slice(0,7))).toMatchObject({opening:15000,received:5000,spent:1000,closing:19000})
    await mutate('setMemberRole',{id:MANAGER,role:'owner'})
    await login(MANAGER)
    expect((await snapshot()).personal).toEqual({accounts:[],entries:[]})
    expect((await db.query('select * from public.personal_entries')).rows).toHaveLength(0)
    expect((await snapshot()).transactions[0]).toMatchObject({id:link.businessTransactionId,description:'Owner withdrawal'})
    await expect(mutate('addPersonalExpense',{id:crypto.randomUUID(),accountId,date:today(),category:'Other',description:'Unauthorized',amount:1000})).rejects.toThrow('your personal cashbook')
  })

  it('rolls back both sides of a withdrawal when the business cash day is closed',async()=>{
    const accountId=crypto.randomUUID()
    await mutate('addPersonalAccount',{id:accountId,name:'Private wallet',openingBalance:0})
    await expect(mutate('addOwnerWithdrawal',{id:crypto.randomUUID(),accountId,businessAccountId:CASH,branchId:BR,date:today(),amount:1000})).rejects.toThrow('Closed days')
    const s=await snapshot()
    expect(s.transactions).toHaveLength(0)
    expect(s.personal.entries).toHaveLength(0)
  })

  it('recomputes line totals and creates one expense whether saved paid or paid separately',async()=>{
    const items=[{name:'Flour',quantity:2.5,unitPrice:1001},{name:'Packaging',quantity:3,unitPrice:499}]
    const purchase={id:crypto.randomUUID(),branchId:BR,accountId:BANK,supplier:'Mill',date:today(),paid:true,items,total:1}
    await login(STAFF)
    await mutate('addSupplierPurchase',purchase)
    await mutate('addSupplierPurchase',purchase)
    expect((await db.query('select * from public.supplier_purchases')).rows).toHaveLength(0)
    await login()
    const unpaid={...purchase,id:crypto.randomUUID(),date:addDays(today(),-1),paid:false}
    await mutate('addSupplierPurchase',unpaid)
    let s=await snapshot()
    expect(s.purchases.find(p=>p.id===unpaid.id)?.transactionId).toBeNull()
    expect(s.transactions).toEqual([expect.objectContaining({id:purchase.id,amount:4000,type:'expense',category:'Supplier purchase'})])
    const payment={id:unpaid.id,accountId:BANK,date:today()}
    const requestId=crypto.randomUUID()
    await mutate('paySupplierPurchase',payment,requestId)
    await mutate('paySupplierPurchase',payment,requestId)
    await expect(mutate('paySupplierPurchase',payment)).rejects.toThrow('already paid')
    s=await snapshot()
    expect(s.purchases.find(p=>p.id===unpaid.id)).toMatchObject({items,paidDate:today(),transactionId:unpaid.id})
    expect(s.transactions).toHaveLength(2)
    expect(s.transactions.find(t=>t.id===unpaid.id)?.amount).toBe(4000)
  })

  it('rejects invalid item quantities and rolls back purchase records when payment cannot be posted',async()=>{
    const purchase={id:crypto.randomUUID(),branchId:BR,accountId:CASH,supplier:'Mill',date:today(),paid:true,items:[{name:'Flour',quantity:1,unitPrice:12000}]}
    await expect(mutate('addSupplierPurchase',{...purchase,items:[{...purchase.items[0],quantity:0.0001}]})).rejects.toThrow('three decimal places')
    await expect(mutate('addSupplierPurchase',purchase)).rejects.toThrow('Closed days')
    const s=await snapshot()
    expect(s.purchases).toHaveLength(0)
    expect(s.transactions).toHaveLength(0)
  })
})

describe('Weerasiri feed and branch controls', () => {
  const dispatch = {
    kind: 'dispatch', id: 'dispatch', revision: 1, day: '2025-01-02', at: '2025-01-02T04:00:00Z',
    productId: '4', product: 'Bread', quantity: 5, quotedPurchaseMinor: 8000, sellingMinor: 12000,
  }
  const token = 'c'.repeat(64)
  async function publish(events: object[]) {
    await db.exec('reset role;set role service_role')
    await db.query('select public.cashdesk_accept_weerasiri_feed($1,$2::jsonb)', [token, JSON.stringify(events)])
  }
  async function seedFeed() {
    await db.exec('reset role')
    await db.query(`insert into public.cashdesk_weerasiri_feeds(branch_id,source,label,token_hash,use_outlet_cost)
      values ($1,'outlet','Outlet',sha256(convert_to($2,'UTF8')),true)`, [BR, token])
    await db.query(`insert into public.cashdesk_weerasiri_feeds(branch_id,source,label,tracking_from)
      values ($1,'manual','CashDesk','2025-01-02')`, [BR])
    await publish([dispatch])
  }

  it('deduplicates retries, replaces corrected events, and isolates branches and feed credentials', async () => {
    await seedFeed()
    await publish([dispatch])
    await publish([{ ...dispatch, revision: 2, quantity: 6 }])
    await publish([dispatch])
    await login(MANAGER)
    const current = await db.query<{event: object}>('select event from public.cashdesk_weerasiri_events')
    expect(current.rows.map(row => row.event)).toEqual([{ ...dispatch, revision: 2, quantity: 6 }])
    await expect(db.query('select token_hash from public.cashdesk_weerasiri_feeds')).rejects.toThrow('permission denied')
    await expect(db.query("select public.cashdesk_accept_weerasiri_feed('test','[]')")).rejects.toThrow('permission denied')
    await login(STAFF)
    expect((await db.query('select event from public.cashdesk_weerasiri_events')).rows).toEqual([])
    await login(OUTSIDER)
    expect((await db.query('select event from public.cashdesk_weerasiri_events')).rows).toEqual([])
  })

  it('accepts dated prices separately, keeps the newest revision and controls user confirmations', async () => {
    await seedFeed()
    const price = { kind: 'outlet_price', id: 'outlet-price-2025-01-02-4', revision: 4,
      day: dispatch.day, productId: dispatch.productId, amountMinor: 10000 }
    const publishBatch = (events: object[]) => db.query('select public.cashdesk_accept_weerasiri_batch($1,$2::jsonb)',
      [token, JSON.stringify(events)])
    await publishBatch([dispatch, price])
    await publishBatch([{ ...price, amountMinor: 5000, revision: 3 }])
    expect((await db.query('select amount_minor,source_revision from public.cashdesk_weerasiri_prices')).rows)
      .toEqual([{ amount_minor: 10000, source_revision: 4 }])
    expect((await db.query('select id from public.cashdesk_weerasiri_events')).rows).toEqual([{ id: dispatch.id }])
    await publishBatch([{ ...price, revision: 5, amountMinor: null }])
    expect((await db.query('select amount_minor,source_revision from public.cashdesk_weerasiri_prices')).rows)
      .toEqual([{ amount_minor: null, source_revision: 5 }])
    const confirm = () => db.query(`insert into public.cashdesk_weerasiri_prices(branch_id,kind,source_key,amount_minor)
      values ($1,'confirmed',$2,13000)`, [BR, dispatch.id])
    await login(MANAGER)
    await confirm()
    expect((await db.query("select amount_minor,recorded_by from public.cashdesk_weerasiri_prices where kind='confirmed'")).rows)
      .toEqual([{ amount_minor: 13000, recorded_by: MANAGER }])
    await login(STAFF)
    await expect(confirm()).rejects.toThrow()
    await login(OUTSIDER)
    expect((await db.query('select amount_minor from public.cashdesk_weerasiri_prices')).rows).toEqual([])
  })

  it('records sale amendments without double counting and guards the quantity after supplier returns', async () => {
    await seedFeed()
    await publish([{ ...dispatch, id: 'returned', kind: 'supplier_return', quantity: 2 }])
    await db.exec("reset role;update public.cashdesk_weerasiri_feeds set tracking_from='2025-01-04' where source='manual'")
    await login(MANAGER)
    const sale = crypto.randomUUID()
    const insert = (revision: number, quantity: number, paid: number, saleId = sale, dispatchId = dispatch.id) =>
      db.query(`insert into public.cashdesk_weerasiri_sales(branch_id,sale_id,revision,dispatch_id,reference,
        sold_at,quantity,returned_units,restocked_units,net_sales_minor,paid_minor)
        values ($1,$2,$3,$4,'Receipt 1','2025-01-03T04:00:00Z',$5,0,0,36000,$6)`, [BR, saleId, revision, dispatchId, quantity, paid])
    await expect(insert(1, 4, 0)).rejects.toThrow('exceeds the units dispatched')
    await insert(1, 3, 0)
    await insert(2, 3, 36000)
    await expect(insert(2, 3, 36000)).rejects.toThrow('Refresh it before saving')
    const result = await db.query('select revision,paid_minor,recorded_by from public.cashdesk_weerasiri_sales order by change_no')
    expect(result.rows).toEqual([{ revision: 1, paid_minor: 0, recorded_by: MANAGER }, { revision: 2, paid_minor: 36000, recorded_by: MANAGER }])
    await login(STAFF)
    await expect(insert(1, 1, 0, crypto.randomUUID())).rejects.toThrow()
  })
})

describe('supplier delivery and payment ledger', () => {
  const juice = {name:'Juice',quantity:10,freeQuantity:2,unitPrice:12000}
  const gift = {name:'Sample',quantity:0,freeQuantity:3,unitPrice:0}
  it('keeps free products separate and never posts a free delivery to the closed drawer',async()=>{
    const free = supplierPurchase({accountId:CASH,reference:'GIFT-1',paid:false,items:[gift]})
    await login(STAFF)
    await mutate('addSupplierPurchase',free)
    await mutate('addSupplierPurchase',free)
    await mutate('addSupplierPurchase',supplierPurchase({reference:'INV-105',items:[juice,gift],total:1}))
    await login()
    const data = await snapshot()
    expect(data.purchases).toHaveLength(2)
    expect(data.purchases.find(p=>p.id===free.id)).toMatchObject({reference:'GIFT-1',items:[gift],transactionId:null,paidDate:null})
    expect(data.purchases.find(p=>p.reference==='INV-105')?.items).toEqual([juice,gift])
    expect(data.transactions).toEqual([expect.objectContaining({amount:120000})])
    await expect(mutate('paySupplierPurchase',{id:free.id,date:today(),accountId:BANK})).rejects.toThrow('Free deliveries')
    await expect(mutate('addSupplierPurchase',{...free,id:crypto.randomUUID(),reference:' gift-1 '})).rejects.toThrow('already exists')
  })
  it('rejects invalid and ambiguous delivery lines',async()=>{
    for (const item of [{...gift,freeQuantity:0},{...gift,unitPrice:1},{...juice,freeQuantity:-1},
      {...juice,freeQuantity:0.0001},{...juice,freeQuantity:'2'},{...juice,freeQuantity:null}]) {
      await expect(mutate('addSupplierPurchase',supplierPurchase({reference:'DEL',paid:false,items:[item]}))).rejects.toThrow()
    }
    await expect(mutate('addSupplierPurchase',supplierPurchase({items:[gift],paid:false}))).rejects.toThrow('reference')
    expect((await snapshot()).purchases).toHaveLength(0)
  })
  it('posts only actual payments, deduplicates retries and protects the remaining invoice balance',async()=>{
    const supplierId=crypto.randomUUID()
    await mutate('addSupplier',{id:supplierId,branchId:BR,name:'Mill',contact:'Nimal',terms:30})
    const invoice=supplierPurchase({supplierId,reference:'FL-104',paid:false,dueDate:addDays(today(),10),
      items:[{name:'Flour',quantity:10,unitPrice:250000}]})
    await mutate('addSupplierPurchase',invoice)
    expect((await snapshot()).transactions).toHaveLength(0)
    const payment={id:invoice.id,date:today(),accountId:BANK,amount:1000000}
    const requestId=crypto.randomUUID()
    await mutate('paySupplierPurchase',payment,requestId)
    await mutate('paySupplierPurchase',payment,requestId)
    expect((await snapshot()).purchases[0].transactionId).toBeNull()
    await expect(mutate('paySupplierPurchase',{...payment,amount:1500001},crypto.randomUUID())).rejects.toThrow('outstanding')
    await mutate('paySupplierPurchase',{...payment,amount:1500000},crypto.randomUUID())
    const data=await snapshot()
    expect(data.purchases[0]).toMatchObject({transactionId:invoice.id,dueDate:addDays(today(),10),reference:'FL-104'})
    expect(data.transactions.map(t=>t.amount).sort()).toEqual([1000000,1500000])
    for(const t of data.transactions){
      expect(t).toMatchObject({purchaseId:invoice.id,supplierId})
      expect(t.description).toContain('FL-104')
    }
  })
  it('accepts an initial staff installment and charges only the remainder at settlement',async()=>{
    const supplierId=crypto.randomUUID()
    const vendor={id:supplierId,branchId:BR,name:'Mill',contact:'Nimal',terms:30}
    await mutate('addSupplier',vendor)
    await expect(mutate('addSupplier',{...vendor,id:crypto.randomUUID(),name:'mill'})).rejects.toThrow('already registered')
    const invoice=supplierPurchase({supplier:'MILL',reference:'INV-105',paid:false,paidAmount:50000,items:[juice],paymentNote:'First installment'})
    await login(STAFF)
    await mutate('addSupplierPurchase',invoice)
    await mutate('addSupplierPurchase',invoice)
    await login(MANAGER)
    expect((await snapshot()).transactions).toEqual([expect.objectContaining({amount:50000,supplierId,paymentNote:'First installment'})])
    await mutate('paySupplierPurchase',{id:invoice.id,date:today(),accountId:BANK},crypto.randomUUID())
    expect((await snapshot()).transactions.map(t=>t.amount).sort()).toEqual([50000,70000])
  })
})
