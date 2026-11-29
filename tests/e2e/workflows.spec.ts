import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import ExcelJS from 'exceljs'
import type { Snapshot } from '../../src/lib/domain'
async function records(page:Page){return page.evaluate(()=>JSON.parse(localStorage.getItem('bb-cashdesk-demo-v1')!) as Snapshot)}
async function open(page:Page,path='/'){await page.goto(path);await expect(page.locator('main h1')).toBeVisible()}
const total=(s:Snapshot)=>s.accounts.reduce((n,a)=>n+a.openingBalance,0)+s.transactions.reduce((n,t)=>n+(t.type==='income'?t.amount:-t.amount),0)
const drawer=(s:Snapshot)=>s.accounts.find(a=>a.type==='cash')!
const drawerBalance=(s:Snapshot)=>drawer(s).openingBalance+s.transactions.filter(t=>t.accountId===drawer(s).id).reduce((n,t)=>n+(t.type==='income'?t.amount:-t.amount),0)
async function addIncome(page:Page,description='Afternoon business sales'){
  await open(page);await page.getByRole('button',{name:'Record income',exact:true}).click();const dialog=page.getByRole('dialog')
  await dialog.getByLabel('Description',{exact:true}).fill(description);await dialog.getByLabel('Amount (LKR)',{exact:true}).fill('123.45');await dialog.getByRole('button',{name:'Save income',exact:true}).click();await expect(dialog).not.toBeVisible()
}
test('records business income with exact cents and keeps it after reload',async({page})=>{
  await open(page);const before=total(await records(page));await addIncome(page)
  expect(total(await records(page))).toBe(before+12345);await page.reload();await expect(page.getByText('Afternoon business sales',{exact:true})).toBeVisible()
})
test('records bank deposits and safe transfers without increasing sales or total money',async({page})=>{
  await open(page);const before=await records(page),incomeBefore=before.transactions.filter(t=>!t.transferId&&!t.cashDayId&&t.type==='income').reduce((n,t)=>n+t.amount,0)
  for(const [button,amount] of [['Deposit to bank','1000'],['Move to safe','500']] as const){await page.getByRole('button',{name:button,exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Amount (LKR)',{exact:true}).fill(amount);await dialog.getByRole('button',{name:'Save transfer',exact:true}).click();await expect(dialog).not.toBeVisible()}
  const after=await records(page);expect(total(after)).toBe(total(before));expect(drawerBalance(after)).toBe(drawerBalance(before)-150000);expect(after.transfers).toHaveLength(before.transfers.length+2)
  expect(after.transactions.filter(t=>!t.transferId&&!t.cashDayId&&t.type==='income').reduce((n,t)=>n+t.amount,0)).toBe(incomeBefore)
})
test('closes the day with a separate cash-count difference and exports the daily report',async({page})=>{
  await open(page);const before=await records(page),count=(drawerBalance(before)-1000)/100
  await page.getByRole('button',{name:'Close day',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('Closing cash (LKR)',{exact:true}).fill(count.toFixed(2));await dialog.locator('textarea[name="notes"]').fill('Change difference');await dialog.getByRole('button',{name:'Close day',exact:true}).click();await expect(dialog).not.toBeVisible();await expect(page.getByRole('button',{name:'Day closed',exact:true})).toBeDisabled()
  await page.getByRole('button',{name:'Record income',exact:true}).click();await dialog.getByLabel('Amount (LKR)',{exact:true}).fill('100');await dialog.getByRole('button',{name:'Save income',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('Closed days');await dialog.getByRole('button',{name:'Cancel',exact:true}).click()
  await open(page,'/reports');const xlsxEvent=page.waitForEvent('download');await page.getByRole('button',{name:'Export Excel',exact:true}).click();const xlsx=await xlsxEvent,book=new ExcelJS.Workbook();await book.xlsx.readFile((await xlsx.path())!);expect(book.getWorksheet('Daily cash')!.getCell('H2').value).toBe(count);expect(book.getWorksheet('Bank and safe')).toBeDefined()
  const pdfEvent=page.waitForEvent('download');await page.getByRole('button',{name:'Export PDF',exact:true}).click();expect((await readFile((await(await pdfEvent).path())!)).subarray(0,5).toString()).toBe('%PDF-')
})
test('registers and clears a cheque exactly once',async({page})=>{
  await open(page,'/cheques');const before=total(await records(page));await page.getByRole('button',{name:'Register cheque',exact:true}).click();const dialog=page.getByRole('dialog')
  await dialog.getByLabel('Cheque number',{exact:true}).fill('CAFE100');await dialog.getByLabel('Amount (LKR)',{exact:true}).fill('125.35');await dialog.getByLabel('Payee',{exact:true}).fill('Business products supplier');await dialog.getByLabel('Bank on cheque',{exact:true}).fill('Commercial Bank');await dialog.getByRole('button',{name:'Register cheque',exact:true}).click();await expect(dialog).not.toBeVisible();expect(total(await records(page))).toBe(before)
  await page.getByRole('button',{name:'Review cheque CAFE100',exact:true}).click();await dialog.getByLabel('Update status',{exact:true}).selectOption('cleared');await dialog.getByRole('button',{name:'Update status',exact:true}).click();await expect(dialog).not.toBeVisible();const after=await records(page),cheque=after.cheques.find(c=>c.number==='CAFE100')!;expect(after.transactions.filter(t=>t.chequeId===cheque.id)).toHaveLength(1);expect(total(after)).toBe(before-12535)
})
test('restores business records from a valid backup',async({page})=>{
  await open(page);const before=await records(page);await addIncome(page,'Backup test sale');await open(page,'/settings')
  await page.getByLabel('Choose backup file').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(before))});await page.getByRole('dialog').getByRole('button',{name:'Restore backup',exact:true}).click();await expect(page.getByRole('dialog')).not.toBeVisible();expect((await records(page)).transactions).toHaveLength(before.transactions.length)
})
test('keeps business navigation simple and fits phone screens',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await open(page)
  if(testInfo.project.name==='mobile'){await page.getByRole('button',{name:'Open navigation',exact:true}).click();await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Bank & safe',exact:true}).click();await expect(page.locator('main h1')).toContainText('Bank & safe')}
  for(const path of ['/','/transactions','/accounts','/cheques','/reminders','/reports','/settings']){await open(page,path);expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false)}
  await open(page,'/transactions');await page.getByPlaceholder('Search cashbook…').fill('Morning sales');await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Suppliers',exact:true})).toHaveCount(0);await expect(page.locator('body')).not.toContainText('Bakery production');expect(errors).toEqual([])
})

test('manages employee attendance, salary, EPF and ETF without creating a login',async({page})=>{
 await open(page,'/employees');await expect(page.getByRole('heading',{name:'Employees & salary.'})).toBeVisible()
 const before=await records(page)
 await page.getByRole('button',{name:'Add employee',exact:true}).first().click();let dialog=page.getByRole('dialog')
 await dialog.getByLabel('Employee name',{exact:true}).fill('Nimal Cashier');await dialog.getByLabel('Joining date',{exact:true}).fill('2026-01-01')
 await dialog.getByLabel('Monthly salary (LKR)',{exact:true}).fill('50000');await dialog.getByLabel('Calculate EPF',{exact:true}).check();await dialog.getByLabel('Calculate ETF',{exact:true}).check()
 await dialog.getByRole('button',{name:'Save employee',exact:true}).click();await expect(dialog).not.toBeVisible()
 expect((await records(page)).members).toHaveLength(before.members.length)
 await page.getByRole('button',{name:'Attendance & leave',exact:true}).click()
 const day=(await page.evaluate(()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Colombo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()))).replaceAll('/','-')
 await page.getByRole('button',{name:new RegExp('Attendance '+day+':')}).click();dialog=page.getByRole('dialog')
 await dialog.getByLabel('Attendance status',{exact:true}).selectOption('present');await dialog.getByRole('button',{name:'Save attendance',exact:true}).click();await expect(dialog).not.toBeVisible()
 await page.getByRole('button',{name:'Salary & EPF / ETF',exact:true}).click();await page.getByRole('button',{name:'Calculate salary',exact:true}).click();dialog=page.getByRole('dialog')
 await expect(dialog.locator('.salary-breakdown')).toContainText('46,000');await expect(dialog.locator('.salary-breakdown')).toContainText('57,500')
 await dialog.getByLabel('I reviewed attendance, salary and eligible earnings.').check();await dialog.getByRole('button',{name:'Approve salary',exact:true}).click();await expect(dialog).not.toBeVisible()
 expect((await records(page)).transactions).toHaveLength(before.transactions.length)
 const payslipEvent=page.waitForEvent('download');await page.getByRole('button',{name:'Salary slip',exact:true}).click();expect((await readFile((await(await payslipEvent).path())!)).subarray(0,5).toString()).toBe('%PDF-')
 for(const name of ['Pay salary','Record EPF payment','Record ETF payment']){
  await page.getByRole('button',{name,exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'Record payment',exact:true}).click();await expect(dialog).not.toBeVisible()
 }
 const after=await records(page);expect(after.employment.payments).toHaveLength(3);expect(after.transactions.length).toBe(before.transactions.length+3)
 expect(after.employment.payments.reduce((n,p)=>n+p.amount,0)).toBe(5750000)
 await page.reload();await expect(page.getByRole('heading',{name:'Employees & salary.'})).toBeVisible()
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false)
 await page.screenshot({path:`/tmp/cashflow-employees-${test.info().project.name}.png`,fullPage:true})
})

test('switches cashbooks and reports a withdrawal separately from personal spending',async({page})=>{
  await open(page)
  const before=total(await records(page))
  const modes=page.getByRole('navigation',{name:'Cashbook mode'})
  await modes.getByRole('link',{name:'Personal',exact:true}).click()
  await expect(page.locator('h1')).toContainText('Your personal cashbook')
  await page.getByRole('button',{name:'Add personal account'}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByLabel('Personal account name').fill('Wallet')
  await dialog.getByLabel('Starting balance (LKR)').fill('100')
  await dialog.getByRole('button',{name:'Save account'}).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button',{name:'Owner withdrawal'}).click()
  await dialog.getByLabel('Amount (LKR)').fill('75.50')
  await dialog.getByRole('button',{name:'Save withdrawal'}).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button',{name:'Record personal expense'}).click()
  await dialog.getByLabel('Amount (LKR)').fill('24.25')
  await dialog.getByLabel('Category').fill('Groceries')
  await dialog.getByLabel('Description').fill('Private grocery trip')
  await dialog.getByRole('button',{name:'Save expense'}).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByText('Total personal balance').locator('..')).toContainText('151.25')
  await expect(page.getByText('Personal expenses').locator('..')).toContainText('24.25')
  await expect(page.getByText('Private grocery trip')).toBeVisible()
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false)
  await modes.getByRole('link',{name:'Business',exact:true}).click()
  await expect(page.getByText('Private grocery trip')).toHaveCount(0)
  expect(total(await records(page))).toBe(before-7550)
  await open(page,'/reports')
  await expect(page.getByText('Owner withdrawals',{exact:true}).first().locator('..')).toContainText('75.5')
})

test('shows daily attendance in Reminders and clears a backdated entry after a quick action',async({page})=>{
  await open(page,'/employees')
  await page.getByRole('button',{name:'Add employee',exact:true}).first().click()
  const dialog=page.getByRole('dialog')
  await dialog.getByLabel('Employee name').fill('Nimal Cashier')
  await dialog.getByLabel('Joining date').fill('2026-01-01')
  await dialog.getByLabel('Monthly salary (LKR)').fill('50000')
  await dialog.getByRole('button',{name:'Save employee',exact:true}).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('link',{name:/1 unmarked attendance/}).click()
  const status=page.getByLabel('Attendance for Nimal Cashier')
  await expect(status.locator('option')).toHaveText(['Choose status','Present','Absent','Half day','Paid leave','Unpaid leave','Rest day'])
  const date=page.getByLabel('Attendance date')
  await expect(date).toHaveAttribute('min','2026-01-01')
  await date.fill('2026-01-02')
  await status.selectOption('paid_leave')
  await expect(status).toHaveCount(0)
  await expect(page.getByText('All available attendance has been recorded')).toBeVisible()
  expect((await records(page)).employment.attendance).toEqual([expect.objectContaining({date:'2026-01-02',status:'paid_leave'})])
  await date.fill(await date.getAttribute('max') || '')
  await status.selectOption('present')
  await expect(page.getByRole('link',{name:/unmarked attendance/})).toHaveCount(0)
})

test('records itemized purchases and reviews the single linked cashbook expense',async({page})=>{
  await open(page,'/purchases')
  const before=await records(page)
  await page.getByRole('button',{name:'Supplier purchase',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByLabel('Supplier',{exact:true}).fill('Main mill')
  await dialog.getByLabel('Payment account').selectOption(before.accounts.find(a=>a.type==='bank')!.id)
  await dialog.getByLabel('Item name').fill('Flour')
  await dialog.getByLabel('Quantity').fill('2.5')
  await dialog.getByLabel('Unit price (LKR)').fill('10.01')
  await dialog.getByRole('button',{name:'Add item'}).click()
  await dialog.getByLabel('Item name').nth(1).fill('Packaging')
  await dialog.getByLabel('Quantity').nth(1).fill('3')
  await dialog.getByLabel('Unit price (LKR)').nth(1).fill('4.99')
  await expect(dialog.getByText('Purchase total').locator('..')).toContainText('40')
  await dialog.getByRole('button',{name:'Save purchase'}).click()
  await expect(dialog).not.toBeVisible()
  const after=await records(page)
  expect(after.transactions).toHaveLength(before.transactions.length+1)
  expect(after.transactions.find(t=>t.id===after.purchases[0].transactionId)?.amount).toBe(4000)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false)
  await open(page,'/transactions')
  await page.getByRole('button',{name:'View Main mill'}).click()
  await expect(dialog).toContainText('Flour')
  await expect(dialog).toContainText('Packaging')
})

test('presents the monthly cashbook as a summary with income and expenditure tables', async ({page}, testInfo) => {
  await open(page, '/transactions')
  await expect(page.getByRole('heading', {name: /^Cashbook for /})).toBeVisible()
  await expect(page.getByText('Example business', {exact:true})).toBeVisible()
  const summary = page.getByRole('region', {name: 'Cashbook summary'})
  await expect(summary.getByText('Balance as per cashbook')).toBeVisible()
  await expect(summary.getByText('Actual cash in hand')).toBeVisible()
  const income = page.getByRole('table', {name: 'Income entries'})
  const expenditure = page.getByRole('table', {name: 'Expenditure entries'})
  await expect(income.getByRole('rowheader', {name: 'Opening balance'})).toBeVisible()
  await expect(expenditure.getByRole('columnheader', {name: 'Transaction details'})).toBeVisible()
  const left = (await income.boundingBox())!
  const right = (await expenditure.boundingBox())!
  if (testInfo.project.name === 'mobile') {
    expect(right.y).toBeGreaterThan(left.y)
    for (const action of ['Supplier purchase','Record expense','Record income']) {
      const bounds = (await page.getByRole('button',{name:action,exact:true}).boundingBox())!
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    }
  } else { expect(right.y).toBe(left.y);expect(right.x).toBeGreaterThan(left.x) }
  const data = await records(page)
  await page.getByLabel('Cashbook account').selectOption(data.accounts.find(account => account.type === 'bank')!.id)
  await expect(summary.getByText('No cash count for this selection')).toBeVisible()
  await page.getByLabel('Month', {exact:true}).fill('2024-06')
  await expect(page.getByRole('heading', {name: 'Cashbook for June 2024'})).toBeVisible()
  await page.getByRole('button', {name:'Custom range'}).click()
  await expect(page.getByLabel('From date')).toHaveValue('2024-06-01')
  await expect(page.getByLabel('To date')).toHaveValue('2024-06-30')
})
