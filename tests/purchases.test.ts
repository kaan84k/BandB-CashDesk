import { describe, expect, it } from 'vitest'
import { effectiveCost, lineTotal, purchaseItemSchema, purchaseSummary, purchaseTotal, receivedUnits } from '../src/lib/cashbooks'
import { applyCommand, supplierBalance, today, validateSnapshot } from '../src/lib/domain'
import { createDemo, DEMO_USER } from '../src/lib/seed'

const juice = {name:'Juice', quantity:10, freeQuantity:2, unitPrice:12000}
const sample = {name:'Sample', quantity:0, freeQuantity:1, unitPrice:0}

describe('supplier deliveries', () => {
  it('counts free units only in the received quantity and delivery cost denominator', () => {
    expect(receivedUnits(juice)).toBe(12)
    expect(lineTotal(juice)).toBe(120000)
    expect(effectiveCost(juice)).toBe(10000)
    expect(effectiveCost(sample)).toBe(0)
    expect(purchaseTotal([juice, sample])).toBe(120000)
    expect(purchaseTotal([sample])).toBe(0)
    expect(receivedUnits({...juice, quantity:0.1, freeQuantity:0.2})).toBe(0.3)
    expect(effectiveCost({...juice, quantity:1, freeQuantity:2, unitPrice:100})).toBe(33)
    for (const freeQuantity of [-1, 0.0001, 1000000, 0]) {
      expect(purchaseItemSchema.safeParse({...sample, freeQuantity}).success).toBe(false)
    }
  })
  it('preserves legacy single-payment backups and rejects missing or mismatched links', () => {
    const data = createDemo()
    const bank = data.accounts.find(a => a.type === 'bank')!
    const payload = {id:crypto.randomUUID(), branchId:bank.branchId, accountId:bank.id, date:today(), supplier:'Mill', paid:true,
      items:[{name:'Flour', quantity:2.5, unitPrice:1001}]}
    const saved = applyCommand(data,{type:'addSupplierPurchase',payload},DEMO_USER)
    delete saved.transactions[0].purchaseId
    expect(purchaseSummary(validateSnapshot(saved).purchases[0], saved.transactions)).toMatchObject({paid:2503, due:0})
    saved.transactions[0].amount++
    expect(() => validateSnapshot(saved)).toThrow()
    saved.transactions.shift()
    expect(() => validateSnapshot(saved)).toThrow()
  })
  it('carries the balance until the last installment and blocks overpayment', () => {
    const data = createDemo()
    const bank = data.accounts.find(a => a.type === 'bank')!
    const supplier = data.suppliers[0]
    const before = supplierBalance(supplier,data)
    const payload = {id:crypto.randomUUID(), branchId:bank.branchId, accountId:bank.id, date:today(), supplier:supplier.name,
      supplierId:supplier.id, paid:false, paidAmount:50000, reference:'INV-105', items:[juice,sample]}
    const saved = applyCommand(data,{type:'addSupplierPurchase',payload},DEMO_USER)
    expect(supplierBalance(supplier,saved)).toBe(before + 70000)
    expect(purchaseSummary(saved.purchases[0],saved.transactions)).toMatchObject({status:'Partial',paid:50000,due:70000})
    const pay = (amount:number) => applyCommand(saved,{type:'paySupplierPurchase',
      payload:{id:payload.id,amount,accountId:bank.id,date:today()}},DEMO_USER)
    expect(() => pay(70001)).toThrow('exceeds')
    const final = pay(70000)
    expect(supplierBalance(supplier,final)).toBe(before)
    expect(final.transactions.filter(t => t.purchaseId === payload.id).map(t => t.amount)).toEqual([70000,50000])
    expect(purchaseSummary(final.purchases[0],final.transactions)).toMatchObject({status:'Paid',due:0})
  })
})
