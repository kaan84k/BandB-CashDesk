export function Brand({ size = 42 }: { size?: number }) {
  return <div className="brand">
    <img src="/favicon.svg" alt="" width={size} height={size}/>
    <div><strong>Cashflow</strong><small>BUSINESS CASHBOOK</small></div>
  </div>
}
