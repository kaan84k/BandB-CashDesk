import type { ReactNode } from 'react'
import { ArrowLeftRight, BookOpen } from 'lucide-react'
import { Brand } from './Brand'

export function AuthLayout({ children }: { children: ReactNode }) {
  return <div className="login-layout">
    <section className="login-story">
      <Brand/>
      <div>
        <span className="eyebrow">YOUR BUSINESS, CONNECTED.</span>
        <h1>One workspace.<br/>Every cash movement.</h1>
        <p>A clear view of daily cash, bank deposits, safe transfers and cheques. Built around your business.</p>
        <div className="login-illustration" aria-hidden="true">
          <BookOpen size={96} strokeWidth={1}/>
          <ArrowLeftRight size={58} strokeWidth={1}/>
        </div>
      </div>
      <small>Clear records. Confident decisions.</small>
    </section>
    <section className="login-main">{children}</section>
  </div>
}

export function AuthStatus({ title, children }: { title?: string; children: ReactNode }) {
  return <AuthLayout>
    <div className="login-form auth-status">
      {title && <h2>{title}</h2>}
      {children}
    </div>
  </AuthLayout>
}
