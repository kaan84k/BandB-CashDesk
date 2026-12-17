import { z } from 'zod'
import type { Transaction } from './domain'

const id = z.string().uuid()
const name = z.string().trim().min(1, 'Enter a name or description').max(160)
const date = z.iso.date()
const cents = z.number().int().min(0).max(999_999_999_999)
const amount = cents.positive('Amount must be greater than zero')

export const personalAccountSchema = z.object({
  id, name, openingBalance: cents,
})
export const personalExpenseSchema = z.object({
  id, accountId: id, date, category: name, description: name, amount,
})
export const withdrawalSchema = personalExpenseSchema.omit({category: true, description: true}).extend({
  branchId: id, businessAccountId: id,
})
const personalEntrySchema = personalExpenseSchema.extend({
  kind: z.enum(['expense', 'withdrawal']),
  businessTransactionId: id.nullable(),
}).refine(entry => (entry.kind === 'withdrawal') === Boolean(entry.businessTransactionId))

export const personalCashbookSchema = z.object({
  accounts: z.array(personalAccountSchema).default([]),
  entries: z.array(personalEntrySchema).default([]),
})
export type PersonalCashbook = z.infer<typeof personalCashbookSchema>
export type PersonalAccount = z.infer<typeof personalAccountSchema>
export type PersonalEntry = z.infer<typeof personalEntrySchema>

const units = z.number().nonnegative().max(999_999).multipleOf(0.001, 'Enter up to three decimal places')
export const purchaseItemSchema = z.object({
  name, quantity: units, freeQuantity: units.optional(), unitPrice: cents,
}).refine(item => item.quantity > 0 || (item.freeQuantity ?? 0) > 0, 'Enter billed or free units')
  .refine(item => item.quantity > 0 || item.unitPrice === 0, 'Free-only items must have a zero price')

const paymentNote = z.string().trim().max(300).nullish()
const deliverySchema = z.object({
  id, branchId: id, supplier: name, supplierId: id.nullish(), date, accountId: id,
  reference: z.string().trim().max(80).nullish(), dueDate: date.nullish(),
  items: z.array(purchaseItemSchema).min(1, 'Add at least one item').max(50),
})
function validDelivery(delivery: z.infer<typeof deliverySchema>) {
  return (!delivery.dueDate || delivery.dueDate >= delivery.date) &&
    (delivery.items.some(i => i.quantity > 0) || Boolean(delivery.reference))
}
export const purchaseInputSchema = deliverySchema.extend({
  paid: z.boolean(), paidAmount: amount.optional(), paymentNote,
}).refine(validDelivery, 'Check the due date and include a delivery reference for free stock')
export const purchasePaymentSchema = z.object({id, accountId: id, date, amount: amount.optional(), paymentNote})
export const purchaseSchema = deliverySchema.extend({
  transactionId: id.nullable(),
  paidDate: date.nullable(),
}).refine(validDelivery).refine(purchase => (Boolean(purchase.transactionId) === Boolean(purchase.paidDate)) &&
  (!purchase.paidDate || purchase.paidDate >= purchase.date))
export type Purchase = z.infer<typeof purchaseSchema>
export type PurchaseItem = z.infer<typeof purchaseItemSchema>
export type CashbookCommand =
  | {type: 'addPersonalAccount'; payload: PersonalAccount}
  | {type: 'addPersonalExpense'; payload: z.infer<typeof personalExpenseSchema>}
  | {type: 'addOwnerWithdrawal'; payload: z.infer<typeof withdrawalSchema>}
  | {type: 'addSupplierPurchase'; payload: z.infer<typeof purchaseInputSchema>}
  | {type: 'paySupplierPurchase'; payload: z.infer<typeof purchasePaymentSchema>}

export function receivedUnits({quantity, freeQuantity = 0}: PurchaseItem) {
  return (Math.round(quantity * 1000) + Math.round(freeQuantity * 1000)) / 1000
}
export function effectiveCost(item: PurchaseItem) {
  const units = Math.round(receivedUnits(item) * 1000)
  return Math.round(lineTotal(item) * 1000 / units)
}

export function lineTotal({quantity, unitPrice}: PurchaseItem) {
  const thousandths = BigInt(Math.round(quantity * 1000))
  return Number((thousandths * BigInt(unitPrice) + 500n) / 1000n)
}
export function purchaseTotal(items: PurchaseItem[]) {
  const total = items.reduce((sum, item) => sum + lineTotal(item), 0)
  if (total === 0 && items.length && items.every(i => i.quantity === 0 && (i.freeQuantity ?? 0) > 0)) return 0
  return amount.parse(total)
}

// Index the ledger once for invoice lists and full snapshot validation.
export function purchasePayments(transactions: Transaction[]) {
  const byPurchase = new Map<string, Transaction[]>()
  for (const t of transactions) {
    if (!t.purchaseId && t.category !== 'Supplier purchase') continue
    const key = t.purchaseId ?? t.id
    const payments = byPurchase.get(key)
    if (payments) payments.push(t)
    else byPurchase.set(key, [t])
  }
  return byPurchase
}

export function purchaseSummary(purchase: Purchase, ledger: Transaction[] | Map<string, Transaction[]>) {
  const total = purchaseTotal(purchase.items)
  // Original single-payment records only have the link from purchase to expense.
  const transactions = Array.isArray(ledger) ? ledger : ledger.get(purchase.id) ?? []
  const payments = transactions.filter(t => t.purchaseId === purchase.id || t.id === purchase.transactionId)
  const paid = payments.reduce((sum, t) => sum + t.amount, 0)
  const due = total - paid
  const status = !total ? 'Free' : !due ? 'Paid' : paid ? 'Partial' : 'Unpaid'
  return {total, payments, paid, due, status}
}

export function personalBalance(book: PersonalCashbook, accountId?: string, before?: string) {
  const accounts = book.accounts.filter(a => !accountId || a.id === accountId)
  const opening = accounts.reduce((sum, account) => sum + account.openingBalance, 0)
  return book.entries.filter(e => (!accountId || e.accountId === accountId) && (!before || e.date < before))
    .reduce((sum, entry) => sum + (entry.kind === 'expense' ? -entry.amount : entry.amount), opening)
}

export function personalMonthlyReport(book: PersonalCashbook, month: string) {
  const opening = personalBalance(book, undefined, month + '-01')
  const entries = book.entries.filter(entry => entry.date.startsWith(month + '-'))
    .sort((a, b) => b.date.localeCompare(a.date))
  const categories = new Map<string, number>()
  let received = 0
  let spent = 0
  for (const entry of entries) {
    if (entry.kind === 'withdrawal') received += entry.amount
    else {
      spent += entry.amount
      categories.set(entry.category, (categories.get(entry.category) ?? 0) + entry.amount)
    }
  }
  return {opening, entries, received, spent, closing: opening + received - spent,
    categories: [...categories.entries()].sort((a, b) => b[1] - a[1])}
}
