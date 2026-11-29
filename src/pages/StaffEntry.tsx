import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { CheckCircle2, ChevronRight, LockKeyhole, LogOut, ShoppingBag } from 'lucide-react'
import { supabase, useStore } from '../lib/store'
import { SupplierPurchaseForm } from '../components/SupplierPurchase'
import { Empty } from '../components/ui'

export default function StaffEntry() {
  const {entryData: context, online, syncError, refresh, syncing, setRecovery} = useStore()
  const location = useLocation()
  const navigate = useNavigate()
  const [formVersion, setFormVersion] = useState(0)
  const [confirmation, setConfirmation] = useState('')

  useEffect(() => {
    if (location.pathname !== '/entry') navigate('/entry', {replace: true})
  }, [location.pathname, navigate])

  if (!context) return null
  const branchNames = new Map(context.branches.map(branch => [branch.id, branch.name]))
  const accounts = context.branches.length > 1
    ? context.accounts.map(account => ({...account, name: `${account.name} · ${branchNames.get(account.branchId)}`}))
    : context.accounts

  return <div className="staff-shell">
    <header className="staff-header">
      <a href="/entry" className="brand"><img src="/favicon.svg" alt="" width="36" height="36"/><div><strong>Cashflow</strong><small>WORKSPACE</small></div></a>
      <div className="staff-user">
        <span className="access-pill"><ShoppingBag size={14}/>Supplier entry</span>
        <span>{context.user.name}</span>
        <button className="icon-button" aria-label="Change password" onClick={() => setRecovery(true)}><LockKeyhole size={17}/></button>
        <button className="icon-button" aria-label="Sign out" onClick={() => void supabase?.auth.signOut()}><LogOut size={18}/></button>
      </div>
    </header>
    <main className="staff-main staff-purchase-main">
      <div className="staff-breadcrumb">{context.cafe.name}<ChevronRight size={13}/><span>Supplier entry</span></div>
      <div className="staff-heading">
        <div><h1>Supplier purchases</h1><p>Enter the supplier, payment details, and items for each purchase.</p></div>
      </div>
      {(!online || syncError) && <div className="connection-banner" role="alert">
        <div><strong>{!online ? 'You’re offline. Your form is kept.' : 'Refresh your connection before saving.'}</strong><p>{syncError}</p></div>
        <button className="button secondary" disabled={!online || syncing} onClick={() => void refresh()}>Retry connection</button>
      </div>}
      <section className="panel staff-form-panel" aria-label="Enter a supplier purchase">
        {confirmation && <div className="entry-confirmation" role="status"><CheckCircle2 size={20}/><span>{confirmation}</span></div>}
        {accounts.length > 0
          ? <SupplierPurchaseForm key={formVersion} accounts={accounts} onSaved={message => {
            setConfirmation(message)
            setFormVersion(version => version + 1)
          }}/>
          : <Empty title="No payment accounts available" description="Ask your business owner to add a payment account for your location."/>}
      </section>
    </main>
    <footer className="staff-footer">Cashflow<span>All amounts in LKR · Sri Lanka time</span></footer>
  </div>
}
