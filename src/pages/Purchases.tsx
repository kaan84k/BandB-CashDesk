import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { useScope } from '../lib/store'
import { formatDate } from '../lib/domain'
import { purchaseTotal } from '../lib/cashbooks'
import { Badge, Empty, Money, PageHeading } from '../components/ui'
import { ReviewPurchase } from '../components/SupplierPurchase'
import type { PageActions } from './Dashboard'

export default function Purchases({onAdd}: PageActions) {
  const {purchases, accounts} = useScope()
  const [selected, setSelected] = useState<string | null>(null)
  const purchase = purchases.find(p => p.id === selected)
  const ordered = [...purchases].sort((a, b) => b.date.localeCompare(a.date))
  return <>
    <PageHeading eyebrow="BUSINESS CASHBOOK" title="Supplier purchases." description="Review items, totals, and payments for each purchase."
      action={<><Link className="button secondary" to="/purchases/weerasiri">From Weerasiri</Link><button className="button primary" onClick={() => onAdd('purchase')}><Plus size={17}/>Supplier purchase</button></>}/>
    <section className="panel">
      {ordered.length ? <div className="table-scroll"><table><thead><tr><th>Supplier</th><th>Purchase date</th><th>Status</th><th className="text-right">Total</th></tr></thead>
        <tbody>{ordered.map(p => <tr key={p.id}><td><button className="payee-link" onClick={() => setSelected(p.id)}>{p.supplier}</button><small className="cell-note">{p.items.length} {p.items.length === 1 ? 'item' : 'items'}</small></td>
          <td className="nowrap">{formatDate(p.date)}</td><td><Badge tone={p.paidDate ? 'success' : 'warning'}>{p.paidDate ? 'Paid' : 'Unpaid'}</Badge></td>
          <td className="text-right nowrap"><Money value={purchaseTotal(p.items)}/></td></tr>)}</tbody>
      </table></div> : <Empty title="No supplier purchases yet" description="Add a purchase to record its items and payment status."/>}
    </section>
    {purchase && <ReviewPurchase key={purchase.id} purchase={purchase} accounts={accounts} onClose={() => setSelected(null)}/>}
  </>
}
