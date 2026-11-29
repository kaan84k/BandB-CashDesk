import { useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { lineTotal, purchaseItemSchema, purchaseTotal, type Purchase } from '../lib/cashbooks'
import { formatDate, parseMoney, today, type Account, type Command } from '../lib/domain'
import { useStore } from '../lib/store'
import { errorMessage } from './EntryForm'
import { Modal, Money } from './ui'

type PaymentAccount = Pick<Account, 'id' | 'name' | 'branchId'>
type Draft = {id: string; name: string; quantity: string; price: string}
const blankItem = (): Draft => ({id: crypto.randomUUID(), name: '', quantity: '1', price: ''})
function readItem(draft: Draft) {
  return purchaseItemSchema.parse({name: draft.name, quantity: Number(draft.quantity), unitPrice: parseMoney(draft.price, true)})
}
function previewTotal(draft: Draft) {
  try {
    return lineTotal(readItem({...draft, name: 'Item'}))
  } catch {
    return 0
  }
}

export function SupplierPurchaseForm({accounts, onClose, onSaved}: {accounts: PaymentAccount[]; onClose?: () => void; onSaved?: (notice: string) => void}) {
  const {busy, execute, notify, online, syncError} = useStore()
  const [id] = useState(() => crypto.randomUUID())
  const [items, setItems] = useState<Draft[]>(() => [blankItem()])
  const [error, setError] = useState('')
  const total = items.reduce((sum, item) => sum + previewTotal(item), 0)
  const updateItem = (id: string, field: 'name' | 'quantity' | 'price', value: string) =>
    setItems(previous => previous.map(item => item.id === id ? {...item, [field]: value} : item))
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const fields = new FormData(event.currentTarget)
    try {
      const account = accounts.find(a => a.id === fields.get('account'))
      if (!account) throw new Error('Choose a payment account')
      const lines = items.map(readItem)
      purchaseTotal(lines)
      const paid = fields.get('payment') === 'paid'
      const command: Command = {type: 'addSupplierPurchase', payload: {id, accountId: account.id, branchId: account.branchId,
        supplier: String(fields.get('supplier') ?? '').trim(), date: String(fields.get('date')), paid, items: lines}}
      const synced = await execute(command)
      const notice = synced ? (paid ? 'Purchase and linked expense saved.' : 'Unpaid purchase saved.') : 'Purchase saved. Refresh to see the updated records.'
      if (onSaved) onSaved(notice)
      else notify(notice)
      onClose?.()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  const form = <form className={onClose ? 'entry-form' : 'entry-form staff-form'} onSubmit={submit}>
      {error && <div className="form-error" role="alert">{error}</div>}
      <label>Supplier<input name="supplier" maxLength={160} required/></label>
      <div className="form-grid"><label>Purchase date<input name="date" type="date" defaultValue={today()} max={today()} required/></label>
        <label>Payment status<select name="payment"><option value="paid">Paid</option><option value="unpaid">Unpaid</option></select></label></div>
      <label>Payment account<select name="account" required defaultValue=""><option value="" disabled>Choose an account</option>{accounts.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}</select></label>
      <div className="purchase-lines"><h3 className="form-section-title">Items</h3>
        {items.map((item, index) => <fieldset className="purchase-line" key={item.id}>
          <legend>Item {index + 1}</legend>
          <label>Item name<input value={item.name} maxLength={160} required onChange={e => updateItem(item.id, 'name', e.target.value)}/></label>
          <div className="form-grid"><label>Quantity<input type="number" min="0.001" max="999999" step="0.001" inputMode="decimal" value={item.quantity} required onChange={e => updateItem(item.id, 'quantity', e.target.value)}/></label>
            <label>Unit price (LKR)<input inputMode="decimal" value={item.price} required placeholder="0.00" onChange={e => updateItem(item.id, 'price', e.target.value)}/></label></div>
          <div className="purchase-line-total"><span>Line total <strong><Money value={previewTotal(item)}/></strong></span>
            {items.length > 1 && <button type="button" className="icon-button" aria-label={`Remove item ${index + 1}`} onClick={() => setItems(previous => previous.filter(row => row.id !== item.id))}><Trash2 size={17}/></button>}</div>
        </fieldset>)}
        <button type="button" className="button secondary small" disabled={items.length >= 50} onClick={() => setItems(previous => [...previous, blankItem()])}><Plus size={16}/>Add item</button>
      </div>
      <div className="purchase-total"><strong>Purchase total</strong><strong><Money value={total}/></strong></div>
      <div className="form-footer">
        {onClose && <button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancel</button>}
        <button className="button primary" disabled={busy || !online || Boolean(syncError)}>{busy ? 'Saving…' : 'Save purchase'}</button>
      </div>
    </form>
  return onClose
    ? <Modal open title="Supplier purchase" description="Record a purchase with its item quantities and prices." onClose={() => {if (!busy) onClose()}}>{form}</Modal>
    : form
}

export function PurchaseItems({purchase}: {purchase: Purchase}) {
  return <div className="purchase-details">
    <div className="table-scroll"><table><thead><tr><th>Item</th><th>Qty</th><th className="text-right">Unit price</th><th className="text-right">Total</th></tr></thead>
      <tbody>{purchase.items.map((item, index) => <tr key={index}><td>{item.name}</td><td>{item.quantity}</td><td className="text-right nowrap"><Money value={item.unitPrice}/></td><td className="text-right nowrap"><Money value={lineTotal(item)}/></td></tr>)}</tbody>
    </table></div>
    <div className="purchase-total"><strong>Purchase total</strong><strong><Money value={purchaseTotal(purchase.items)}/></strong></div>
  </div>
}

export function ReviewPurchase({purchase, accounts, onClose}: {purchase: Purchase; accounts: PaymentAccount[]; onClose: () => void}) {
  const {busy, execute, notify, online, syncError} = useStore()
  const [requestId] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const pay = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const fields = new FormData(event.currentTarget)
    try {
      const synced = await execute({type: 'paySupplierPurchase', requestId, payload: {id: purchase.id, accountId: String(fields.get('account')), date: String(fields.get('date'))}})
      notify(synced ? 'Payment and linked expense saved.' : 'Payment saved. Refresh to see the updated records.')
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return <Modal open title={purchase.supplier} description={`Supplier purchase · ${formatDate(purchase.date)}`} onClose={() => {if (!busy) onClose()}}>
    <div className="entry-form">
      <PurchaseItems purchase={purchase}/>
      {purchase.paidDate ? <p className="form-note">Paid {formatDate(purchase.paidDate)} from {accounts.find(a => a.id === purchase.accountId)?.name}.</p> :
        <form onSubmit={pay} className="entry-form purchase-payment">
          {error && <div className="form-error" role="alert">{error}</div>}
          <div className="form-grid"><label>Payment date<input name="date" type="date" defaultValue={today()} min={purchase.date} max={today()} required/></label>
            <label>Payment account<select name="account" required defaultValue={purchase.accountId}>{accounts.filter(a => a.branchId === purchase.branchId).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label></div>
          <div className="form-footer"><button className="button primary" disabled={busy || !online || Boolean(syncError)}>{busy ? 'Saving…' : 'Mark paid'}</button></div>
        </form>}
    </div>
  </Modal>
}
