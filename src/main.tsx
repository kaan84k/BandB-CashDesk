import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import '@fontsource/poppins/latin-400.css'
import '@fontsource/poppins/latin-500.css'
import '@fontsource/poppins/latin-600.css'
import '@fontsource/poppins/latin-700.css'
import './styles.css'
import './enterprise.css'
import App from './App'
import { StoreProvider } from './lib/store'
import { AppUpdate } from './components/AppUpdate'
import { AuthStatus } from './components/AuthLayout'

class ErrorBoundary extends Component<{children:ReactNode},{error:Error|null}>{
  state:{error:Error|null}={error:null}
  static getDerivedStateFromError(error:Error){return {error}}
  render(){if(this.state.error)return <AuthStatus title="Cashflow couldn’t open this view."><p>Your saved records have not been removed. Reload to try again.</p><button className="button primary" onClick={()=>location.reload()}>Reload Cashflow</button></AuthStatus>;return this.props.children}
}
createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><StoreProvider><AppUpdate/><ErrorBoundary><App/></ErrorBoundary></StoreProvider></BrowserRouter></StrictMode>)
