import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Empty, Money, PageHeading } from '../components/ui'
import { formatDate, today } from '../lib/domain'
import { supabase, useStore } from '../lib/store'
import { buildWeerasiriReport, useWeerasiri } from '../lib/useWeerasiri'
import type { DispatchSummary, ManualSale } from '../lib/weerasiri'
import type { FeedEvent } from '../../supabase/functions/weerasiri-feed/protocol'

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const localNow = () => today() + 'T' + clock.format(new Date())
const rupees = (amount: number | null) => amount === null ? '' : (amount / 100).toFixed(2)
function moneyField(form: FormData, name: string) {
  const text = String(form.get(name) ?? '').trim()
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) return null
  const [whole, cents = ''] = text.split('.')
  return Number(whole) * 100 + Number(cents.padEnd(2, '0'))
}

function SaleForm({ branchId, rows, sale, onSaved }: {
  branchId: string; rows: DispatchSummary[]; sale?: ManualSale; onSaved: () => void
}) {
  const { online } = useStore()
  const [id] = useState(() => sale?.sale_id ?? crypto.randomUUID())
  const [product, setProduct] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const available = rows.filter(row => row.available > 0)
  const products = [...new Map(available.map(row => [row.dispatch.productId, row.dispatch.product]))]
    .sort((a, b) => a[1].localeCompare(b[1]))
  const dispatches = available.filter(row => row.dispatch.productId === product)
    .sort((a, b) => a.dispatch.day.localeCompare(b.dispatch.day) || Date.parse(a.dispatch.at) - Date.parse(b.dispatch.at))

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || busy || !online) return
    const fields = new FormData(event.currentTarget)
    const voided = fields.has('voided')
    const actual = voided ? 0 : moneyField(fields, 'sales')
    const paid = voided ? 0 : moneyField(fields, 'paid')
    const quantity = sale?.quantity ?? Number(fields.get('quantity'))
    const returned = Number(fields.get('returned') ?? 0)
    const restocked = Number(fields.get('restocked') ?? 0)
    if (actual === null || (paid === null && String(fields.get('paid') ?? '').trim()) ||
      !Number.isSafeInteger(quantity) || quantity < 1 || returned > quantity || restocked > returned) {
      setError('Check the units and enter valid amounts in LKR.')
      return
    }
    const at = sale?.sold_at ?? String(fields.get('soldAt')) + ':00+05:30'
    if (!Number.isFinite(Date.parse(at)) || Date.parse(at) > Date.now()) {
      setError('Enter a valid sale date and time through now.')
      return
    }
    const payload = {
      branch_id: branchId, sale_id: id, revision: (sale?.revision ?? 0) + 1,
      dispatch_id: sale?.dispatch_id ?? String(fields.get('dispatch')), reference: sale?.reference ?? String(fields.get('reference')).trim(),
      sold_at: new Date(at).toISOString(),
      quantity, returned_units: returned, restocked_units: restocked,
      net_sales_minor: actual, paid_minor: paid, voided,
    }
    setError('')
    setBusy(true)
    try {
      const write = await supabase.from('cashdesk_weerasiri_sales').insert(payload)
      if (!write.error) { onSaved(); return }
      const { data: existing } = await supabase.from('cashdesk_weerasiri_sales')
        .select('dispatch_id,reference,sold_at,quantity,returned_units,restocked_units,net_sales_minor,paid_minor,voided')
        .eq('branch_id', branchId).eq('sale_id', id).eq('revision', payload.revision).maybeSingle()
      if (existing && existing.dispatch_id === payload.dispatch_id && existing.reference === payload.reference
        && Date.parse(existing.sold_at) === Date.parse(payload.sold_at) && existing.quantity === quantity
        && existing.returned_units === returned && existing.restocked_units === restocked
        && existing.net_sales_minor === actual && existing.paid_minor === paid && existing.voided === voided) {
        onSaved()
        return
      }
      setError(write.error.code === '22023' ? write.error.message : write.error.code === '23505'
        ? 'This bill reference is already recorded for the selected dispatch. Open the saved sale to amend it.'
        : 'CashDesk could not save this sale. Check the connection and the selected dispatch.')
    } catch {
      setError('CashDesk could not confirm the save. Retry this form to check it safely.')
    } finally { setBusy(false) }
  }

  return <form className="panel entry-form" onSubmit={event => void save(event)}>
    <h2>{sale ? 'Update ' + sale.reference : 'Record a Weerasiri sale'}</h2>
    {!sale && <>
      <label>Product<select value={product} required onChange={event => setProduct(event.target.value)}>
        <option value="">Choose product</option>{products.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>Dispatch<select name="dispatch" key={product} required disabled={!product}>
        {dispatches.length === 0 && <option value="">Choose a product first</option>}
        {dispatches.map(row => <option key={row.dispatch.id} value={row.dispatch.id}>
          {formatDate(row.dispatch.day)} · {row.available} units available
        </option>)}
      </select></label>
      <label>Bill reference<input name="reference" maxLength={64} required/></label>
      <label>Sale date and time (Sri Lanka)<input type="datetime-local" name="soldAt" defaultValue={localNow()} max={today() + 'T23:59'} required/></label>
      <label>Quantity sold<input name="quantity" type="number" defaultValue={1} min={1} max={999999} required/></label>
    </>}
    <label>Actual sales after discounts and refunds (LKR)<input name="sales" inputMode="decimal" defaultValue={sale ? rupees(sale.net_sales_minor) : ''} required/></label>
    <label>Money received after refunds (LKR)<input name="paid" inputMode="decimal" defaultValue={sale ? rupees(sale.paid_minor) : ''} placeholder="Blank if unconfirmed"/></label>
    {sale && <>
      <label>Units returned by the customer<input type="number" name="returned" min={0} max={sale.quantity} defaultValue={sale.returned_units} required/></label>
      <label>Returned units added back to stock<input type="number" name="restocked" min={0} max={sale.quantity} defaultValue={sale.restocked_units} required/></label>
      <label><input type="checkbox" name="voided" defaultChecked={sale.voided} disabled={(sale.paid_minor ?? 0) > 0}/> Void this sale</label>
    </>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="button primary" disabled={!online || busy || (!sale && !product)}>{busy ? 'Saving…' : 'Save sale'}</button>
  </form>
}

type Movement = Extract<FeedEvent, { kind: 'dispatch' | 'supplier_return' }>
function ConfirmAmount({ branchId, movements, onSaved }: { branchId: string; movements: Movement[]; onSaved: () => void }) {
  const { online } = useStore()
  const [kind, setKind] = useState<Movement['kind']>('supplier_return')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || !online || busy) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const amount = moneyField(fields, 'amount')
    if (amount === null || (kind === 'dispatch' && amount > 999_999_999)) { setError('Enter a valid LKR amount.'); return }
    setBusy(true)
    setError('')
    try {
      const { error } = await supabase.from('cashdesk_weerasiri_amounts').insert({
        branch_id: branchId, movement_id: fields.get('movement'), amount_minor: amount,
      })
      if (error) setError('CashDesk could not save this amount. Check the selected dispatch or return.')
      else { form.reset(); onSaved() }
    } catch { setError('CashDesk could not confirm the supplier amount. Review the connection and retry.') } finally { setBusy(false) }
  }
  return <form className="panel entry-form" onSubmit={event => void save(event)}>
    <h2>Confirm a supplier amount</h2>
    <label>Amount type<select value={kind} onChange={event => setKind(event.target.value === 'dispatch' ? 'dispatch' : 'supplier_return')}>
      <option value="supplier_return">Credit for a supplier return</option><option value="dispatch">Purchase price per unit</option>
    </select></label>
    <label>{kind === 'dispatch' ? 'Dispatch' : 'Return'}<select name="movement" required key={kind}>
      <option value="">Choose {kind === 'dispatch' ? 'dispatch' : 'return'}</option>
      {movements.filter(item => item.kind === kind).map(item => <option value={item.id} key={item.id}>
        {formatDate(item.day)} · {item.product} · {item.quantity} units
      </option>)}
    </select></label>
    <label>{kind === 'dispatch' ? 'Unit purchase price (LKR)' : 'Total supplier credit (LKR)'}<input name="amount" inputMode="decimal" required/></label>
    {kind === 'supplier_return' && <p className="form-note">Enter 0 to confirm a return with no credit.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="button primary" disabled={!online || busy}>{busy ? 'Saving…' : 'Save amount'}</button>
  </form>
}

function Entry({ branchId }: { branchId: string }) {
  const { data, error, reload } = useWeerasiri(branchId)
  const [editing, setEditing] = useState<string>()
  const [formKey, setFormKey] = useState(0)
  const [search, setSearch] = useState('')
  const [saved, setSaved] = useState('')
  const report = useMemo(() => data ? buildWeerasiriReport(data) : null, [data])
  if (error) return <p className="form-error" role="alert">{error}</p>
  if (!data || !report) return <p role="status">Loading Weerasiri dispatches…</p>
  const sale = data.sales.find(item => item.sale_id === editing)
  const rows = [...data.sales].filter(item => item.reference.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => Date.parse(b.sold_at) - Date.parse(a.sold_at)).slice(0, 30)
  const movements = data.events.filter((item): item is Movement => item.kind === 'dispatch' || item.kind === 'supplier_return')
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  return <>
    {saved && <p role="status">{saved}</p>}
    {data.feeds.some(feed => feed.source === 'manual' && feed.enabled) && <>
      <SaleForm key={sale ? sale.sale_id + ':' + sale.revision : formKey} branchId={branchId} rows={report.rows} sale={sale}
        onSaved={() => { setSaved('Sale saved.'); setEditing(undefined); setFormKey(value => value + 1); reload?.() }}/>
      <section className="panel">
        <h2>Saved sales</h2>
        <label>Bill reference <input type="search" value={search} onChange={event => setSearch(event.target.value)}/></label>
        {rows.length > 0 && <div className="table-scroll"><table>
          <thead><tr><th>Bill reference</th><th>Product</th><th>Actual sales</th><th>Money received</th></tr></thead>
          <tbody>{rows.map(item => <tr key={item.sale_id}>
            <td><button className="payee-link" onClick={() => { setEditing(item.sale_id); window.scrollTo(0, 0) }}>{item.reference}</button>{item.voided && ' · Voided'}</td>
            <td>{movements.find(movement => movement.id === item.dispatch_id)?.product ?? 'Dispatch unavailable'}</td>
            <td><Money value={item.net_sales_minor}/></td>
            <td>{item.paid_minor === null ? 'Unconfirmed' : <Money value={item.paid_minor}/>}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>
    </>}
    <ConfirmAmount branchId={branchId} movements={movements} onSaved={() => { setSaved('Supplier amount saved.'); reload?.() }}/>
  </>
}

export default function WeerasiriEntry() {
  const { data, branch, demo } = useStore()
  const branchId = branch === 'all' ? data?.branches[0]?.id : branch
  return <>
    <PageHeading eyebrow="SUPPLIER PURCHASES" title="Weerasiri sales and credits" description="Record customer payments and supplier amounts in LKR."
      action={<Link className="button secondary" to="/purchases/weerasiri">View live report</Link>}/>
    {demo ? <Empty title="Connected sales entry" description="Sign in to record Weerasiri sales for your branch."/> :
      branchId && <Entry key={branchId} branchId={branchId}/>}
  </>
}
