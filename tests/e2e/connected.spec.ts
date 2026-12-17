import { expect, test, type Page } from '@playwright/test'
import { addDays, applyCommand, today, type Command } from '../../src/lib/domain'
import { createDemo, DEMO_USER } from '../../src/lib/seed'

async function backend(page: Page, options: { setup?: boolean; missingSchema?: boolean; staff?:boolean; invitation?:boolean; removed?:boolean; weerasiri?:boolean; weerasiriHistory?:boolean } = {}) {
  let data = createDemo(), setup = options.setup ?? false
  let removed=options.removed??false, financeReads=0, joined=!options.invitation, mutationCalls = 0, loseSaveResponse = false, loseRefresh = false, failNextSnapshot = false
  const manualSales: Array<Record<string, unknown>> = []
  const dispatchDay = options.weerasiriHistory ? addDays(today(), -1) : today()
  const priceRecords: Array<Record<string, unknown>> = options.weerasiriHistory ? [{
    change_no:1,kind:'outlet_close',source_key:'bread-price',product_id:'22',price_day:dispatchDay,amount_minor:10000,
  }] : []
  const receipts = new Map<string, string>(), recoveries: string[] = [], passwords: string[] = []
  const user = { id: DEMO_USER.id, aud: 'authenticated', role: 'authenticated', email: DEMO_USER.email, email_confirmed_at: new Date().toISOString(), created_at: new Date().toISOString(), app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [] }
  const token = [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'), Buffer.from(JSON.stringify({ sub: user.id, role: 'authenticated', aud: 'authenticated', email: user.email, iat: Math.floor(Date.now()/1000), exp: Math.floor(Date.now()/1000)+3600 })).toString('base64url'), 'test-signature'].join('.')
  await page.route('https://cashdesk-test.supabase.co/**', async route => {
    const request = route.request(), url = new URL(request.url())
    const body = request.postDataJSON() ?? {}
    const reply = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify(value) })
    if (request.method() === 'OPTIONS') { await reply({}); return }
    if (url.pathname.endsWith('/token')) { await reply({ access_token: token, refresh_token: 'test-refresh-token', expires_in: 3600, token_type: 'bearer', user }); return }
    if (url.pathname.endsWith('/logout')) { await reply({}); return }
    if (url.pathname.endsWith('/recover')) { recoveries.push(body.email); await reply({}); return }
    if (url.pathname.endsWith('/user')) { if (request.method() === 'PUT') passwords.push(body.password); await reply(user); return }
    if (url.pathname.endsWith('/signup')) { await reply({ ...user, email_confirmed_at: null }); return }
    if (url.pathname.endsWith('/cashdesk_health')) { await reply(options.missingSchema ? {code:'PGRST202',message:'Could not find function public.cashdesk_health'} : {app:'bb-cashdesk',schemaVersion:10}, options.missingSchema ? 404 : 200); return }
    if (url.pathname.endsWith('/cashdesk_workspace_state')) { await reply(removed?{status:'access_removed'}:!joined?{status:'invitation_pending',invitations:[{id:'test-invitation',companyName:'Neighbourhood Store',invitedBy:'Business owner'}]}:{ status: setup ? 'setup_required' : 'ready',role:options.staff?'staff':'owner' }); return }
    if(url.pathname.endsWith('/cashdesk_accept_invitation')){joined=true;await reply(null);return}
    if(url.pathname.endsWith('/cashdesk_entry_context')){await reply({role:'staff',user:{...DEMO_USER,role:'staff'},cafe:{id:data.branches[0].id,name:'Neighbourhood Store'},branches:data.branches.map(({id,name})=>({id,name})),accounts:data.accounts.map(({id,branchId,name,type})=>({id,branchId,name,type,bank:''})),days:[]});return}
    if(url.pathname.endsWith('/cashdesk_people')){await reply({members:data.members,invitations:[]});return}
    if(url.pathname.endsWith('/invite-staff')){await reply({message:'Invitation email sent. Staff will join this business after verifying their email.'});return}
    if (url.pathname.endsWith('/cashdesk_create_workspace')) {
      setup = false
      data = { ...data, branches: [{ ...data.branches[0], name: body.branch_name, location: body.branch_location }], members: [{ ...DEMO_USER, name: body.profile_name }], companyName:body.company_name, accounts: data.accounts.map(a=>({...a,openingBalance:0})), cashDays:[],transfers:[], transactions: [], suppliers: [], invoices: [], cheques: [], audit: [] }
      await reply({created:true}); return
    }
    if (url.pathname.endsWith('/cashdesk_snapshot')) {
      financeReads++;if(options.staff){await reply({message:'Financial access denied'},403);return}
      if (failNextSnapshot) { failNextSnapshot = false; await reply({message:'Connection timed out'},503); return }
      await reply(data); return
    }
    if (url.pathname.endsWith('/cashdesk_mutate')) {
      mutationCalls++
      const command = body.command as Command
      const existing = receipts.get(command.requestId!)
      if (!existing) { data = applyCommand(data, command, options.staff ? {...DEMO_USER,role:'staff'} : DEMO_USER); receipts.set(command.requestId!, JSON.stringify(command)) }
      else expect(existing).toBe(JSON.stringify(command))
      if (loseSaveResponse) { loseSaveResponse = false; await route.abort('failed'); return }
      if (loseRefresh) { loseRefresh = false; failNextSnapshot = true }
      await reply(null); return
    }
    if (options.weerasiri && url.pathname.endsWith('/cashdesk_weerasiri_feeds')) {
      await reply([{ id:'outlet',source:'outlet',label:'Outlet',enabled:true,use_outlet_cost:true },
        { id:'manual',source:'manual',label:'CashDesk',enabled:true,tracking_from:today() }])
      return
    }
    if (options.weerasiri && url.pathname.endsWith('/cashdesk_weerasiri_events')) {
      await reply(Number(url.searchParams.get('change_no')?.slice(3) ?? 0) ? [] : [
        { id:'bread-dispatch',source:'outlet',change_no:1,event:{ kind:'dispatch',id:'bread-dispatch',revision:1,
          day:dispatchDay,at:dispatchDay+'T00:00:00+05:30',productId:'22',product:'Weerasiri Bread',quantity:50,
          quotedPurchaseMinor:8000,sellingMinor:options.weerasiriHistory ? null : 12000 } },
        ...(options.weerasiriHistory ? [{id:'bread-return',source:'outlet',change_no:2,event:{kind:'supplier_return',
          id:'bread-return',revision:1,day:dispatchDay,at:dispatchDay+'T10:00:00+05:30',productId:'22',product:'Weerasiri Bread',quantity:5}}] : []),
      ])
      return
    }
    if (options.weerasiri && url.pathname.endsWith('/cashdesk_weerasiri_prices')) {
      if (request.method() === 'POST') { priceRecords.push({ ...body,change_no:priceRecords.length+1 }); await reply(null,201) }
      else await reply(priceRecords.filter(row => Number(row.change_no) > Number(url.searchParams.get('change_no')?.slice(3) ?? 0)))
      return
    }
    if (options.weerasiri && url.pathname.endsWith('/cashdesk_weerasiri_sales')) {
      if (request.method() === 'POST') { manualSales.push({ ...body,change_no:manualSales.length+1 }); await reply(null,201) }
      else await reply(manualSales.filter(row => Number(row.change_no) > Number(url.searchParams.get('change_no')?.slice(3) ?? 0)))
      return
    }
    if (url.pathname.includes('/rest/v1/')) { await reply([]); return }
    throw new Error(`Unexpected mock endpoint: ${url.pathname}`)
  })
  return {
    token,
    updateWeerasiriPayment: (amount: number) => {
      const sale = manualSales.at(-1)
      if (sale) manualSales.push({...sale,paid_minor:amount,revision:Number(sale.revision)+1,change_no:manualSales.length+1})
    },
    get data() { return data }, get mutationCalls() { return mutationCalls }, get financeReads(){return financeReads}, recoveries, passwords,
    loseNextSaveResponse: () => { loseSaveResponse = true },
    failRefreshAfterSave: () => { loseRefresh = true },
    revokeCurrentAccess:()=>{removed=true},
    restoreCurrentAccess:()=>{removed=false},
  }
}
async function login(page: Page) {
  await page.goto('/')
  await page.getByLabel('Email address').fill(DEMO_USER.email)
  await page.getByLabel('Password',{exact:true}).fill('test-owner-password')
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
}
async function income(page: Page, description: string) {
  await page.getByRole('button',{name:'Record income',exact:true}).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Description',{exact:true}).fill(description)
  await dialog.getByLabel('Amount (LKR)',{exact:true}).fill('123.45')
  return dialog
}

test('signs into a connected workspace and never persists a demo ledger',async({page})=>{
  await backend(page);await login(page)
  await expect(page.locator('h1')).toContainText('Your business, today.')
  expect(await page.evaluate(()=>localStorage.getItem('bb-cashdesk-demo-v1'))).toBeNull()
  await page.reload();await expect(page.locator('h1')).toContainText('Your business, today.')
  if(await page.getByRole('button',{name:'Open navigation',exact:true}).isVisible())await page.getByRole('button',{name:'Open navigation',exact:true}).click()
  await page.getByRole('button',{name:'Sign out',exact:true}).click()
  await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible();await expect(page.locator('.drawer-balance')).toHaveCount(0)
})
test('guides an owner through creation of an empty private workspace',async({page})=>{
  const state=await backend(page,{setup:true});await login(page)
  await expect(page.getByRole('heading',{name:'Set up your business.'})).toBeVisible()
  await page.getByLabel('Your name',{exact:true}).fill('Owner Name')
  await page.getByLabel('Business name',{exact:true}).fill('Neighbourhood Store')
  await page.getByRole('button',{name:'Create private workspace',exact:true}).click()
  await expect(page.locator('h1')).toContainText('Your business, today.')
  await expect(page.locator('.drawer-balance')).toContainText('Open your cash day')
  expect(state.data.transactions).toHaveLength(0)
})
test('explains missing database migrations instead of opening a demo',async({page})=>{
  await backend(page,{missingSchema:true});await page.goto('/')
  await expect(page.getByRole('alert')).toContainText('needs the Cashflow migrations')
  expect(await page.evaluate(()=>localStorage.getItem('bb-cashdesk-demo-v1'))).toBeNull()
})
test('retries a lost save response with the same command and only one movement',async({page})=>{
  const state=await backend(page);await login(page);await expect(page.locator('.drawer-balance')).toBeVisible()
  const before=state.data.transactions.length;state.loseNextSaveResponse()
  const dialog=await income(page,'Safe retry sale');await dialog.getByRole('button',{name:'Save income',exact:true}).click()
  await expect(dialog.getByRole('alert')).toBeVisible();await expect(dialog.getByLabel('Description',{exact:true})).toHaveValue('Safe retry sale')
  await dialog.getByRole('button',{name:'Save income',exact:true}).click();await expect(dialog).not.toBeVisible()
  expect(state.data.transactions).toHaveLength(before+1);expect(state.mutationCalls).toBe(2)
})
test('keeps a confirmed save successful when the following refresh fails',async({page})=>{
  const state=await backend(page);await login(page);await expect(page.locator('.drawer-balance')).toBeVisible();state.failRefreshAfterSave()
  const dialog=await income(page,'Confirmed server sale');await dialog.getByRole('button',{name:'Save income',exact:true}).click();await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('status')).toContainText('Saved on the server')
  await expect(page.locator('.connection-banner')).toBeVisible();expect(state.mutationCalls).toBe(1)
  await page.getByRole('button',{name:'Retry connection',exact:true}).click();await expect(page.locator('.connection-banner')).toHaveCount(0)
  await expect(page.getByText('Confirmed server sale',{exact:true})).toBeVisible();expect(state.mutationCalls).toBe(1)
})
test('keeps an open form while offline and saves after reconnecting',async({page,context})=>{
  await backend(page);await login(page);await expect(page.locator('.drawer-balance')).toBeVisible()
  const dialog=await income(page,'Reconnect sale');await context.setOffline(true)
  await dialog.getByRole('button',{name:'Save income',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('Refresh the connection')
  await expect(dialog.getByLabel('Description',{exact:true})).toHaveValue('Reconnect sale')
  await context.setOffline(false);await dialog.getByRole('button',{name:'Save income',exact:true}).click();await expect(dialog).not.toBeVisible()
})
test('offers password recovery and account confirmation without external emails',async({page})=>{
  const state=await backend(page);await page.goto('/')
  await page.getByRole('button',{name:'Forgot password?',exact:true}).click();await page.getByLabel('Email address').fill(DEMO_USER.email)
  await page.getByRole('button',{name:'Send reset link',exact:true}).click();await expect(page.getByRole('status')).toContainText('If that account exists')
  expect(state.recoveries).toEqual([DEMO_USER.email])
  await page.getByRole('button',{name:'Back to sign in',exact:true}).click();await page.getByRole('button',{name:'New business? Get started',exact:true}).click()
  await page.getByLabel('Email address').fill('new-owner@example.com');await page.getByLabel('Password',{exact:true}).fill('test-new-owner-password')
  await page.getByRole('button',{name:'Create account',exact:true}).click();await expect(page.getByRole('status')).toContainText('Check your email')
})


test('completes the password recovery callback before opening financial records',async({page})=>{
  const state=await backend(page)
  const fragment=new URLSearchParams({access_token:state.token,refresh_token:'test-refresh-token',expires_in:'3600',token_type:'bearer',type:'recovery'})
  await page.goto('/#'+fragment.toString())
  await expect(page.getByRole('heading',{name:'Choose your password.'})).toBeVisible()
  await page.getByLabel('New password',{exact:true}).fill('replacement-test-password')
  await page.getByLabel('Confirm password',{exact:true}).fill('replacement-test-password')
  await page.getByRole('button',{name:'Save password',exact:true}).click()
  await expect(page.locator('h1')).toContainText('Your business, today.')
  expect(state.passwords).toEqual(['replacement-test-password'])
})

test('staff can open only the supplier entry form and load no financial snapshot',async({page})=>{
  const state=await backend(page,{staff:true});await login(page)
  await expect(page.getByRole('heading',{name:'Supplier purchases',exact:true})).toBeVisible()
  await expect(page).toHaveURL(/\/entry$/)
  for(const path of ['/reports','/transactions','/purchases','/personal','/team','/cheques']){
    await page.goto(path)
    await expect(page).toHaveURL(/\/entry$/)
    await expect(page.getByRole('button',{name:'Save purchase',exact:true})).toBeVisible()
  }
  expect(state.financeReads).toBe(0)
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await expect(page.getByRole('link',{name:/Reports|Cashbook|Team/})).toHaveCount(0)
  await expect(page.getByRole('button',{name:/Record income|Record expense|Move money|Cheque|Daily cash|Mark paid/})).toHaveCount(0)
  await expect(page.locator('.drawer-balance,.today-totals')).toHaveCount(0)
  expect(await page.evaluate(()=>localStorage.getItem('bb-cashdesk-demo-v1'))).toBeNull()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
})
test('an invited teammate joins the existing business with supplier entry access',async({page})=>{
  const state=await backend(page,{staff:true,invitation:true});await login(page)
  await expect(page.getByRole('heading',{name:'Join your team.'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Set up your business.'})).toHaveCount(0)
  await page.getByRole('button',{name:'Join business',exact:true}).click()
  await expect(page).toHaveURL(/\/entry$/);expect(state.financeReads).toBe(0)
})
test('the owner can invite supplier entry staff from team administration',async({page})=>{
  await backend(page);await login(page);await page.goto('/team')
  await expect(page.getByRole('heading',{name:'Team & access.'})).toBeVisible()
  await expect(page.getByText('Purchases only',{exact:true})).toBeVisible()
  await page.getByLabel('Full name',{exact:true}).fill('New teammate')
  await page.getByLabel('Email address',{exact:true}).fill('teammate@example.com')
  await page.getByRole('button',{name:'Send invitation',exact:true}).click()
  await expect(page.getByRole('status')).toContainText('Invitation email sent')
  await page.screenshot({path:`/tmp/cashdesk-team-${test.info().project.name}.png`,fullPage:true})
})

test('staff can enter paid and unpaid purchases and retry a lost response',async({page})=>{
  const state=await backend(page,{staff:true});await login(page)
  const before=state.data.transactions.length
  const bank=state.data.accounts.find(a=>a.type==='bank')!
  const save=page.getByRole('button',{name:'Save purchase',exact:true})
  const supplier=page.getByLabel('Supplier',{exact:true})
  async function fillPurchase(name:string,status:'paid'|'unpaid'){
    await supplier.fill(name)
    await page.getByLabel('Payment account').selectOption(bank.id)
    await page.getByLabel('Payment status').selectOption(status)
    await page.getByLabel('Item name').fill('Flour')
    await page.getByLabel('Quantity').fill('2.5')
    await page.getByLabel('Unit price (LKR)').fill('10.01')
  }
  await fillPurchase('First mill','paid')
  state.loseNextSaveResponse()
  await save.click()
  await expect(page.getByRole('alert')).toContainText('could not be confirmed')
  await expect(supplier).toHaveValue('First mill')
  await save.click()
  await expect(page.getByRole('status')).toContainText('Purchase and linked expense saved')
  await expect(supplier).toHaveValue('')
  await fillPurchase('Second mill','unpaid')
  await save.click()
  await expect(page.getByRole('status')).toContainText('Unpaid purchase saved')
  expect(state.data.purchases).toHaveLength(2)
  expect(state.data.purchases.find(p=>p.supplier==='Second mill')?.transactionId).toBeNull()
  expect(state.data.transactions).toHaveLength(before+1)
  expect(state.data.transactions.find(t=>t.description==='First mill')?.amount).toBe(2503)
  expect(state.mutationCalls).toBe(3);expect(state.financeReads).toBe(0)
})

test('owners confirm user removal, retain their own access and can safely retry a lost response',async({page})=>{
  const state=await backend(page);await login(page);await page.goto('/team')
  await expect(page.getByRole('button',{name:`Remove ${DEMO_USER.name}`,exact:true})).toHaveCount(0)
  const member=state.data.members.find(m=>m.role==='staff')!,before=state.data.transactions.length
  await page.getByRole('button',{name:`Remove ${member.name}`,exact:true}).click()
  const dialog=page.getByRole('dialog');await expect(dialog).toContainText(member.email)
  await dialog.getByRole('button',{name:'Keep access',exact:true}).click()
  await expect(page.getByRole('button',{name:`Remove ${member.name}`,exact:true})).toBeVisible()
  await page.getByRole('button',{name:`Remove ${member.name}`,exact:true}).click();state.loseNextSaveResponse()
  await dialog.getByRole('button',{name:'Remove access',exact:true}).click();await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByRole('button',{name:'Remove access',exact:true}).click();await expect(dialog).not.toBeVisible()
  await expect(page.getByRole('status')).toContainText('access was removed')
  await expect(page.getByRole('button',{name:`Remove ${member.name}`,exact:true})).toHaveCount(0)
  expect(state.data.transactions).toHaveLength(before);expect(state.data.audit.filter(a=>a.action==='removeMember')).toHaveLength(1)
  await page.screenshot({path:`/tmp/cashflow-team-${test.info().project.name}.png`,fullPage:true})
})
test('a removed session loses its financial screen on the next access refresh',async({page})=>{
  const state=await backend(page);await login(page);await expect(page.locator('.drawer-balance')).toBeVisible()
  await page.getByRole('button',{name:'View Morning sales',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible()
  const before=state.financeReads;state.revokeCurrentAccess();await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('heading',{name:'Your access has been removed.'})).toBeVisible()
  await expect(page.locator('.money,.sidebar')).toHaveCount(0);expect(state.financeReads).toBe(before)
  await expect(page.getByRole('heading',{name:'Set up your business.'})).toHaveCount(0)
  state.restoreCurrentAccess();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.locator('.drawer-balance')).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(0)
  state.revokeCurrentAccess();await page.goto('/reports');await expect(page.getByRole('heading',{name:'Your access has been removed.'})).toBeVisible()
})
test('Cashflow branding is shared by business owners and supplier entry staff',async({page})=>{
  await backend(page,{staff:true});await page.goto('/')
  await expect(page.locator('.brand strong').first()).toHaveText('Cashflow')
  await expect(page.locator('body')).not.toContainText('Books & Buns')
  await page.getByLabel('Email address').fill(DEMO_USER.email);await page.getByLabel('Password',{exact:true}).fill('test-owner-password')
  await page.getByRole('button',{name:'Sign in',exact:true}).click()
  await expect(page.locator('.staff-header .brand strong')).toHaveText('Cashflow')
  await expect(page).toHaveTitle('Supplier purchases · Cashflow')
})

test('saves owner employee records and retries an uncertain advance without duplicate cash expense',async({page})=>{
 const state=await backend(page);await login(page);await page.goto('/employees')
 await page.getByRole('button',{name:'Add employee',exact:true}).first().click();let dialog=page.getByRole('dialog')
 await dialog.getByLabel('Employee name',{exact:true}).fill('Employee no login');await dialog.getByLabel('Joining date',{exact:true}).fill('2026-01-01');await dialog.getByLabel('Monthly salary (LKR)',{exact:true}).fill('50000')
 await dialog.getByRole('button',{name:'Save employee',exact:true}).click();await expect(dialog).not.toBeVisible()
 const count=state.data.transactions.length;state.loseNextSaveResponse()
 await page.getByRole('button',{name:'Record advance',exact:true}).click();dialog=page.getByRole('dialog')
 await dialog.getByLabel('Amount paid (LKR)',{exact:true}).fill('100')
 await dialog.getByRole('button',{name:'Record payment',exact:true}).click();await expect(dialog.getByRole('alert')).toBeVisible()
 await dialog.getByRole('button',{name:'Record payment',exact:true}).click();await expect(dialog).not.toBeVisible()
 expect(state.data.transactions).toHaveLength(count+1);expect(state.data.employment.advances).toHaveLength(1);expect(state.data.members).toHaveLength(3)
})
test('cashier logins cannot open employee attendance or salary administration',async({page})=>{
 const state=await backend(page,{staff:true});await login(page);await page.goto('/employees');await expect(page).toHaveURL(/\/entry$/)
 await expect(page.getByRole('heading',{name:'Employees & salary.'})).toHaveCount(0);expect(state.financeReads).toBe(0)
})

test('records a Weerasiri sale and shows its confirmed payment and dispatch costs',async({page})=>{
  const state=await backend(page,{weerasiri:true})
  await login(page)
  await expect(page.locator('h1')).toContainText('Your business, today.')
  await page.goto('/purchases/weerasiri')
  await expect(page.getByRole('button',{name:'Weerasiri Bread'})).toBeVisible()
  await page.getByRole('link',{name:'Record sale, price or credit'}).click()
  await page.getByRole('combobox',{name:'Product',exact:true}).selectOption({label:'Weerasiri Bread'})
  await page.getByLabel('Bill reference',{exact:true}).first().fill('B-83')
  await page.getByLabel('Quantity sold').fill('35')
  await page.getByLabel('Actual sales after discounts and refunds (LKR)').fill('4200')
  await page.getByLabel('Money received after refunds (LKR)').fill('4000')
  await page.getByRole('button',{name:'Save sale'}).click()
  await expect(page.getByText('Sale saved.',{exact:true})).toBeVisible()
  await page.getByRole('link',{name:'View live report'}).click()
  const row=page.getByRole('row').filter({hasText:'Weerasiri Bread'})
  await expect(row).toContainText('4,200')
  await expect(row).toContainText('4,000')
  await expect(row).toContainText('6,000')
  await page.getByRole('button',{name:'Weerasiri Bread'}).click()
  await expect(page.getByText(/Bill B-83/)).toBeVisible()
  state.updateWeerasiriPayment(410000)
  await expect(row).toContainText('4,100',{timeout:7500})
})


test('shows historical Outlet estimates and purchase costs based on sold units',async({page})=>{
  await backend(page,{weerasiri:true,weerasiriHistory:true})
  await login(page)
  await expect(page.locator('h1')).toContainText('Your business, today.')
  await page.goto('/purchases/weerasiri')
  const row=page.getByRole('row').filter({hasText:'Weerasiri Bread'})
  await expect(row.locator('.weera-units dd')).toHaveText(['50', '5', '45'])
  await expect(row).toContainText('Outlet estimate')
  await expect(row).toContainText('3,600')
  await expect(page.getByRole('region',{name:'Weerasiri totals for the selected dates'})).toContainText('3,600')
  await expect(row).toContainText('4,500')
  await expect(page.getByText('Sales receipts needed',{exact:true})).toBeVisible()
  expect(await page.locator('.weera-dispatches').evaluate(element => element.scrollWidth <= element.clientWidth + 2)).toBe(true)
  await page.getByRole('button',{name:'Weerasiri Bread'}).click()
  await expect(page.getByText('1 return is still awaiting a credit amount.')).toBeVisible()
  await page.getByRole('link',{name:'Confirm selling price'}).click()
  await expect(page.getByRole('combobox',{name:'Amount type'})).toHaveValue('selling')
  await expect(page.getByRole('combobox',{name:'Dispatch'}).first()).toHaveValue('bread-dispatch')
  await page.getByLabel('Confirmed BandB selling price per unit (LKR)').fill('130')
  await page.getByRole('button',{name:'Save amount'}).click()
  await expect(page.getByText('Selling price confirmed.')).toBeVisible()
  await page.getByRole('link',{name:'View live report'}).click()
  await expect(row).not.toContainText('Outlet estimate')
  await expect(row).toContainText('5,850')
})
