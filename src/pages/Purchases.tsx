import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { useScope, useStore } from '../lib/store'
import { formatDate, today } from '../lib/domain'
import { effectiveCost, lineTotal, purchasePayments, purchaseSummary, receivedUnits, type Purchase } from '../lib/cashbooks'
import { Badge, Empty, Modal, Money, PageHeading, SearchInput } from '../components/ui'
import { ReviewPurchase } from '../components/SupplierPurchase'
import { errorMessage } from '../components/EntryForm'
import type { PageActions } from './Dashboard'

const views = ['Invoices', 'Deliveries', 'Suppliers'] as const
const dateLabel = (date: string) => formatDate(date, {day:'numeric', month:'short', year:'numeric'})

export default function Purchases({onAdd}: PageActions) {
  const {purchases, accounts, transactions, suppliers} = useScope()
  const [selected, setSelected] = useState<string | null>(null)
  const [view, setView] = useState<typeof views[number]>('Invoices')
  const [search, setSearch] = useState('')
  const [register, setRegister] = useState(false)
  const purchase = purchases.find(p => p.id === selected)
  const ledger = purchasePayments(transactions)
  const currentDay = today()
  const query = search.trim().toLowerCase()
  const matches = (value: string) => value.toLowerCase().includes(query)
  const ordered = [...purchases].sort((a, b) => b.date.localeCompare(a.date))
  const invoices = ordered.filter(p => matches(p.supplier) || matches(p.reference ?? '') || p.items.some(i => matches(i.name)))
  const vendors = suppliers.filter(s => matches(s.name) || matches(s.contact)).sort((a,b) => a.name.localeCompare(b.name))
  const supplierCell = (p: Purchase) => <td><button className="payee-link" onClick={() => setSelected(p.id)}>{p.supplier}</button>
    <small className="cell-note">{p.reference || 'No reference'} · {dateLabel(p.date)}</small></td>
  return <>
    <PageHeading eyebrow="BUSINESS CASHBOOK" title="Supplier purchases." description="Check deliveries, review balances and record payments."
      action={<><Link className="button secondary" to="/purchases/weerasiri">From Weerasiri</Link><button className="button primary" onClick={() => onAdd('purchase')}><Plus size={17}/>Supplier purchase</button></>}/>
    <section className="panel purchase-log">
      <div className="purchase-toolbar">
        <div className="segmented">{views.map(v => <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v}
          onClick={() => {setView(v); setSearch('')}}>{v}</button>)}</div>
        <SearchInput value={search} onChange={setSearch} placeholder={view === 'Suppliers' ? 'Supplier or sales rep' : 'Supplier, reference or item'}/>
        {view === 'Suppliers' && <button className="button secondary small" disabled={!accounts.length} onClick={() => setRegister(true)}><Plus size={16}/>Register supplier</button>}
      </div>
      {view === 'Suppliers' ? (vendors.length ?
        <div className="table-scroll"><table><thead><tr><th>Supplier</th><th>Sales rep</th></tr></thead>
          <tbody>{vendors.map(s => <tr key={s.id}><td>{s.name}</td><td>{s.contact || '—'}</td></tr>)}</tbody>
        </table></div> : <Empty title="No suppliers found" description="Register a supplier to reuse their name on purchases."/>)
      : !invoices.length ? <Empty title={query ? 'No matching purchases' : 'No supplier purchases yet'} description={query ? 'Try another supplier, reference or item.' : 'Add a purchase to record a delivery and its payment status.'}/>
      : view === 'Invoices' ? <div className="table-scroll"><table className="invoice-log" aria-label="Invoice log">
        <thead><tr><th>Supplier / invoice</th><th>Status</th><th className="text-right">Total</th><th className="text-right">Paid</th><th className="text-right">Due</th></tr></thead>
        <tbody>{invoices.map(p => {
          const {status, total, paid, due} = purchaseSummary(p, ledger)
          return <tr key={p.id}>{supplierCell(p)}
            <td><Badge tone={due ? 'warning' : 'success'}>{status}</Badge>
              {due > 0 && p.dueDate && <small className="cell-note">{p.dueDate < currentDay ? 'Overdue' : 'Due'} · {dateLabel(p.dueDate)}</small>}</td>
            <td data-label="Total" className="text-right nowrap"><Money value={total}/></td>
            <td data-label="Paid" className="text-right nowrap"><Money value={paid}/></td>
            <td data-label="Due" className="text-right nowrap"><strong><Money value={due}/></strong></td>
          </tr>
        })}</tbody>
      </table></div> : <div className="table-scroll"><table className="delivery-log" aria-label="Delivery log">
        <thead><tr><th>Supplier / delivery</th><th>Product</th><th>Billed</th><th>Free</th><th>Received</th><th className="text-right">Line total</th><th className="text-right">Effective cost / unit</th></tr></thead>
        <tbody>{invoices.flatMap(p => p.items.map((item, index) =>
          matches(p.supplier) || matches(p.reference ?? '') || matches(item.name) ?
            <tr key={p.id + index}>{supplierCell(p)}<td>{item.name}</td>
              <td data-label="Billed">{item.quantity}</td><td data-label="Free">{item.freeQuantity ?? 0}</td><td data-label="Received"><strong>{receivedUnits(item)}</strong></td>
              <td data-label="Line total" className="text-right nowrap"><Money value={lineTotal(item)}/></td>
              <td data-label="Cost / unit" className="text-right nowrap"><Money value={effectiveCost(item)}/></td></tr> : null))}</tbody>
      </table></div>}
    </section>
    {purchase && <ReviewPurchase key={purchase.id} purchase={purchase} accounts={accounts} onClose={() => setSelected(null)}/>}
    {register && <RegisterSupplier branchId={accounts[0].branchId} onClose={() => {setRegister(false); setSearch('')}}/>}
  </>
}

function RegisterSupplier({branchId, onClose}: {branchId: string; onClose: () => void}) {
  const {busy, execute, notify, online, syncError} = useStore()
  const [id] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const name = String(fields.get('name')).trim()
    const contact = String(fields.get('contact')).trim()
    try {
      if (!name || !contact) throw new Error('Enter the supplier and sales rep names')
      const synced = await execute({type: 'addSupplier', payload: {id, branchId, name, contact, phone:'', email:'', terms:30}})
      notify(synced ? 'Supplier registered.' : 'Supplier saved. Refresh to see the updated list.')
      onClose()
    } catch (failure) { setError(errorMessage(failure)) }
  }
  return <Modal open title="Register supplier" description="Save the supplier for this location." onClose={() => {if (!busy) onClose()}}>
    <form className="entry-form" onSubmit={submit}>
      <label>Supplier name<input name="name" maxLength={120} required/></label>
      <label>Sales rep name<input name="contact" maxLength={120} required/></label>
      {error && <div className="form-error" role="alert">{error}</div>}
      <button className="button primary" disabled={busy || !online || Boolean(syncError)}>Register supplier</button>
    </form>
  </Modal>
}
