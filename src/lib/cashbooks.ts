import { z } from 'zod'

const id = z.string().uuid()
const name = z.string().trim().min(1, 'Enter a name or description').max(160)
const date = z.iso.date()
const cents = z.number().int().min(0).max(999_999_999_999)
const amount = cents.positive('Amount must be greater than zero')

export const personalAccountSchema = z.object({
  id, name, openingBalance: cents,
})
export const personalExpenseSchema = z.object({
  id, accountId: id, date, category: name, description: name, amount, withdrawalId: id.nullish(),
})
export const withdrawalSchema = personalExpenseSchema.omit({category: true, description: true, withdrawalId: true}).extend({
  branchId: id, businessAccountId: id,
})
const personalEntrySchema = personalExpenseSchema.extend({
  kind: z.enum(['expense', 'withdrawal']),
  businessTransactionId: id.nullable(),
}).refine(entry => entry.kind === 'withdrawal'
  ? Boolean(entry.businessTransactionId) && !entry.withdrawalId
  : !entry.businessTransactionId)

export const personalCashbookSchema = z.object({
  accounts: z.array(personalAccountSchema).default([]),
  entries: z.array(personalEntrySchema).default([]),
})
export type PersonalCashbook = z.infer<typeof personalCashbookSchema>
export type PersonalAccount = z.infer<typeof personalAccountSchema>
export type PersonalEntry = z.infer<typeof personalEntrySchema>

export const purchaseItemSchema = z.object({
  name,
  quantity: z.number().positive().max(999_999).multipleOf(0.001, 'Enter up to three decimal places'),
  unitPrice: cents,
})
export const purchaseInputSchema = z.object({
  id, branchId: id, supplier: name, date, accountId: id, paid: z.boolean(),
  items: z.array(purchaseItemSchema).min(1, 'Add at least one item').max(50),
})
export const purchasePaymentSchema = z.object({id, accountId: id, date})
export const purchaseSchema = purchaseInputSchema.omit({paid: true}).extend({
  transactionId: id.nullable(),
  paidDate: date.nullable(),
}).refine(purchase => (Boolean(purchase.transactionId) === Boolean(purchase.paidDate)) &&
  (!purchase.paidDate || purchase.paidDate >= purchase.date))
export type Purchase = z.infer<typeof purchaseSchema>
export type PurchaseItem = z.infer<typeof purchaseItemSchema>
export type CashbookCommand =
  | {type: 'addPersonalAccount'; payload: PersonalAccount}
  | {type: 'addPersonalExpense'; payload: z.infer<typeof personalExpenseSchema>}
  | {type: 'addOwnerWithdrawal'; payload: z.infer<typeof withdrawalSchema>}
  | {type: 'addSupplierPurchase'; payload: z.infer<typeof purchaseInputSchema>}
  | {type: 'paySupplierPurchase'; payload: z.infer<typeof purchasePaymentSchema>}

export function lineTotal({quantity, unitPrice}: PurchaseItem) {
  const thousandths = BigInt(Math.round(quantity * 1000))
  return Number((thousandths * BigInt(unitPrice) + 500n) / 1000n)
}
export function purchaseTotal(items: PurchaseItem[]) {
  const total = items.reduce((sum, item) => sum + lineTotal(item), 0)
  return amount.parse(total)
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
