import { useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { effectiveCost, lineTotal, purchaseItemSchema, purchaseSummary, purchaseTotal, receivedUnits, type Purchase } from '../lib/cashbooks'
import { formatDate, parseMoney, today, type Account, type Command, type Supplier } from '../lib/domain'
import { useScope, useStore } from '../lib/store'
import { errorMessage } from './EntryForm'
import { Modal, Money } from './ui'

type PaymentAccount = Pick<Account, 'id' | 'name' | 'branchId'>
type Draft = {id: string; name: string; quantity: string; free: string; price: string}
const blankItem = (): Draft => ({id: crypto.randomUUID(), name: '', quantity: '1', free: '', price: ''})
const freeOnly = (item: Draft) => item.quantity !== '' && Number(item.quantity) === 0
function readItem(draft: Draft) {
  return purchaseItemSchema.parse({name: draft.name, quantity: Number(draft.quantity), freeQuantity: Number(draft.free),
    unitPrice: freeOnly(draft) ? 0 : parseMoney(draft.price, true)})
}
function previewItem(draft: Draft) {
  try {
    return readItem({...draft, name: 'Item', price: draft.price || '0'})
  } catch {
    return null
  }
}

type PurchaseFormProps = {
  accounts: PaymentAccount[]
  suppliers?: Supplier[]
  onClose?: () => void
  onSaved?: (notice: string) => void
}

export function SupplierPurchaseForm({accounts, suppliers = [], onClose, onSaved}: PurchaseFormProps) {
  const {busy, execute, notify, online, syncError, entryData} = useStore()
  const [id] = useState(() => crypto.randomUUID())
  const [items, setItems] = useState<Draft[]>(() => [blankItem()])
  const [error, setError] = useState('')
  const [date, setDate] = useState(today)
  const [status, setStatus] = useState('paid')
  const [accountId, setAccountId] = useState('')
  const [partial, setPartial] = useState('')
  const previews = items.map(previewItem)
  const total = previews.reduce((sum, item) => sum + (item ? lineTotal(item) : 0), 0)
  const free = items.every(freeOnly)
  const credit = !free && status !== 'paid'
  const locations = entryData?.branches.filter(b => accounts.some(a => a.branchId === b.id)) ?? []
  const updateItem = (id: string, field: Exclude<keyof Draft, 'id'>, value: string) =>
    setItems(previous => previous.map(item => item.id === id ? {...item, [field]: value} : item))

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const fields = new FormData(event.currentTarget)
    const field = (name: string) => String(fields.get(name) ?? '').trim()
    try {
      // A free receipt uses the branch of an existing account, without a movement.
      const account = free ? accounts.find(a => !field('location') || a.branchId === field('location')) : accounts.find(a => a.id === accountId)
      if (!account) throw new Error('Choose a payment account')
      const lines = items.map(readItem)
      const amount = purchaseTotal(lines)
      const paid = !free && status === 'paid'
      const paidAmount = !free && status === 'partial' ? parseMoney(partial) : undefined
      if (paidAmount && paidAmount >= amount) throw new Error('Enter less than the total for a partial payment, or choose Paid.')
      const supplier = field('supplier')
      const command: Command = {type: 'addSupplierPurchase', payload: {id, accountId: account.id, branchId: account.branchId,
        supplier, paymentNote: field('paymentNote') || undefined, reference: field('reference') || undefined,
        dueDate: field('dueDate') || undefined, date, paid, paidAmount, items: lines}}
      const synced = await execute(command)
      const notice = !synced ? 'Purchase saved. Refresh to see the updated records.' :
        free ? 'Free delivery saved. No expense recorded.' : paidAmount ? 'Purchase and partial payment saved.' :
        paid ? 'Purchase and linked expense saved.' : 'Unpaid purchase saved.'
      if (onSaved) onSaved(notice)
      else notify(notice)
      onClose?.()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  const form = <form className={onClose ? 'entry-form' : 'entry-form staff-form'} onSubmit={submit}>
      <label>Supplier<input name="supplier" maxLength={160} required list="purchase-suppliers"/></label>
      <datalist id="purchase-suppliers">{suppliers.map(s => <option key={s.id} value={s.name}>{s.contact}</option>)}</datalist>
      <div className="form-grid purchase-fields">
        <label>Invoice / delivery ref.<input name="reference" maxLength={80} required={free} placeholder={free ? 'Required' : 'Optional'}/></label>
        <label>Purchase date<input name="date" type="date" value={date} onChange={e => setDate(e.target.value)} max={today()} required/></label>
      </div>
      <div className="purchase-lines"><h3 className="form-section-title">Items</h3>
        <p className="form-note">Use one line per product. For a free item, enter 0 billed and the number of free units.</p>
        {items.map((item, index) => {
          const preview = previews[index]
          return <fieldset className="purchase-line" key={item.id}>
            <legend>Item {index + 1}</legend>
            <label>Item name<input value={item.name} maxLength={160} required onChange={e => updateItem(item.id, 'name', e.target.value)}/></label>
            <div className="purchase-quantities">
              <label>Billed quantity<input type="number" min="0" max="999999" step="0.001" inputMode="decimal" value={item.quantity} required onChange={e => updateItem(item.id, 'quantity', e.target.value)}/></label>
              <label>Free units<input type="number" min={freeOnly(item) ? '0.001' : '0'} max="999999" step="0.001" inputMode="decimal" placeholder="0" value={item.free} required={freeOnly(item)} onChange={e => updateItem(item.id, 'free', e.target.value)}/></label>
              <label>Unit price (LKR)<input inputMode="decimal" value={freeOnly(item) ? '0' : item.price} disabled={freeOnly(item)} required placeholder="0.00" onChange={e => updateItem(item.id, 'price', e.target.value)}/></label>
            </div>
            <div className="purchase-receipt">
              <span>Received <strong>{preview ? receivedUnits(preview) : '—'}</strong></span>
              <span>Effective cost / unit <strong>{preview && (item.price || freeOnly(item)) ? <Money value={effectiveCost(preview)}/> : '—'}</strong></span>
            </div>
            <div className="purchase-line-total"><span>Line total <strong><Money value={preview ? lineTotal(preview) : 0}/></strong></span>
              {items.length > 1 && <button type="button" className="icon-button" aria-label={`Remove item ${index + 1}`} onClick={() => setItems(previous => previous.filter(row => row.id !== item.id))}><Trash2 size={17}/></button>}</div>
          </fieldset>
        })}
        <button type="button" className="button secondary small" disabled={items.length >= 50} onClick={() => setItems(previous => [...previous, blankItem()])}><Plus size={16}/>Add item</button>
      </div>
      <div className="purchase-total"><strong>Purchase total</strong><strong><Money value={total}/></strong></div>
      {free ? <>
        <p className="form-note">Free delivery. No payment or cashbook expense will be recorded.</p>
        {locations.length > 1 && <label>Location<select name="location" defaultValue={accounts.find(a => a.id === accountId)?.branchId} required>{locations.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}</select></label>}
      </> : <>
        <div className="form-grid purchase-fields">
          <label>Payment status<select value={status} onChange={e => setStatus(e.target.value)}><option value="paid">Paid</option><option value="partial">Partially paid</option><option value="unpaid">Unpaid</option></select></label>
          <label>Payment account<select required value={accountId} onChange={e => setAccountId(e.target.value)}><option value="" disabled>Choose an account</option>{accounts.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}</select></label>
        </div>
        {credit && <div className="form-grid purchase-fields">
          {status === 'partial' && <label>Amount paid (LKR)<input inputMode="decimal" value={partial} onChange={e => setPartial(e.target.value)} required placeholder="0.00"/></label>}
          <label>Due date (optional)<input name="dueDate" type="date" min={date}/></label>
        </div>}
        {status !== 'unpaid' && <PaymentNote/>}
        {credit && <BalancePreview amount={status === 'partial' ? partial : ''} due={total}/>}
      </>}
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="form-footer">
        {onClose && <button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancel</button>}
        <button className="button primary" disabled={busy || !online || Boolean(syncError)}>{busy ? 'Saving…' : 'Save purchase'}</button>
      </div>
    </form>
  return onClose
    ? <Modal open title="Supplier purchase" description="Record the delivery and any payment made on the purchase date." onClose={() => {if (!busy) onClose()}}>{form}</Modal>
    : form
}

function PaymentNote() {
  return <label>Payment description (optional)<input name="paymentNote" maxLength={300} placeholder="e.g. First installment"/></label>
}

function BalancePreview({amount, due}: {amount: string; due: number}) {
  let paid = 0
  try { paid = parseMoney(amount || '0', true) } catch { return null }
  return <div className="purchase-line-total">{paid > due ? 'Payment exceeds the amount due.' : <>Balance due <Money value={due - paid}/></>}</div>
}

export function PurchaseItems({purchase}: {purchase: Purchase}) {
  const {transactions} = useScope()
  const {total, paid, due} = purchaseSummary(purchase, transactions)
  return <div className="purchase-details">
    {purchase.reference && <p className="form-note">Reference · {purchase.reference}</p>}
    {purchase.items.map((item, index) => <div className="purchase-detail" key={index}>
      <div className="purchase-line-total"><strong>{item.name}</strong><Money value={lineTotal(item)}/></div>
      <div>{item.quantity} billed × <Money value={item.unitPrice}/> · {item.freeQuantity ?? 0} free</div>
      <div className="purchase-receipt"><span>Received <strong>{receivedUnits(item)}</strong></span>
        <span>Effective cost / unit <strong><Money value={effectiveCost(item)}/></strong></span></div>
    </div>)}
    <div className="purchase-total"><strong>Purchase total</strong><strong><Money value={total}/></strong></div>
    {total === 0 ? <p className="form-note">Free delivery · No payment needed</p> :
      <div className="purchase-receipt"><span>Paid <Money value={paid}/></span><span>Due <Money value={due}/></span></div>}
    {purchase.dueDate && <p className="form-note">Due date · {formatDate(purchase.dueDate, {day:'numeric',month:'short',year:'numeric'})}</p>}
  </div>
}

export function ReviewPurchase({purchase, accounts, onClose}: {purchase: Purchase; accounts: PaymentAccount[]; onClose: () => void}) {
  const {busy, execute, notify, online, syncError} = useStore()
  const {transactions} = useScope()
  const {payments, due} = purchaseSummary(purchase, transactions)
  const [requestId] = useState(() => crypto.randomUUID())
  const [amount, setAmount] = useState(() => (due / 100).toFixed(2))
  const [error, setError] = useState('')
  const pay = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const fields = new FormData(event.currentTarget)
    try {
      const paid = parseMoney(amount)
      if (paid > due) throw new Error('Payment exceeds the outstanding amount')
      const synced = await execute({type: 'paySupplierPurchase', requestId, payload: {id: purchase.id, amount: paid, paymentNote: String(fields.get('paymentNote') ?? '').trim() || undefined, accountId: String(fields.get('account')), date: String(fields.get('date'))}})
      notify(synced ? 'Payment and linked expense saved.' : 'Payment saved. Refresh to see the updated records.')
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return <Modal open title={purchase.supplier} description={`Supplier purchase · ${formatDate(purchase.date)}`} onClose={() => {if (!busy) onClose()}}>
    <div className="entry-form">
      <PurchaseItems purchase={purchase}/>
      {payments.length > 0 && <section className="purchase-lines"><h3 className="form-section-title">Payments</h3>
        {payments.sort((a,b) => a.date.localeCompare(b.date)).map(t => <div key={t.id} className="purchase-line-total">
          <span>{formatDate(t.date)} · {accounts.find(a => a.id === t.accountId)?.name}{t.paymentNote && <small className="cell-note">{t.paymentNote}</small>}</span><Money value={t.amount}/>
        </div>)}
      </section>}
      {due > 0 && <form onSubmit={pay} className="entry-form purchase-payment">
          <div className="form-grid purchase-fields"><label>Payment date<input name="date" type="date" defaultValue={today()} min={purchase.date} max={today()} required/></label>
            <label>Payment account<select name="account" required defaultValue={purchase.accountId}>{accounts.filter(a => a.branchId === purchase.branchId).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label></div>
          <label>Payment amount (LKR)<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} required/></label>
          <PaymentNote/>
          <BalancePreview amount={amount} due={due}/>
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="form-footer"><button className="button primary" disabled={busy || !online || Boolean(syncError)}>{busy ? 'Saving…' : 'Record payment'}</button></div>
        </form>}
    </div>
  </Modal>
}
