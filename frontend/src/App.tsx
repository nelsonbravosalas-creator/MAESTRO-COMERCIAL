import { useCallback, useEffect, useRef, useState, lazy, Suspense } from 'react'
import './App.css'
import './styles/shared.css'
import Login from './pages/Login'
import { useMaestro } from './stores/maestro-store'
import { useUiActions, shiftUiAction, openUiAction } from './stores/uiActionsStore'
import { useProjects } from './stores/projects-store'
import { api } from './api/api'
import { ToastHost } from './components/ToastHost'
import { ConfirmDialogHost } from './components/ConfirmDialogHost'
import { useChatStore, toggleChat } from './stores/chatStore'

const Quotations = lazy(() => import('./pages/Quotations'))
const ChatPanel = lazy(() => import('./components/ChatPanel'))
const Maintenance = lazy(() => import('./pages/Maintenance'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Clients = lazy(() => import('./pages/Clients'))
const Catalogo = lazy(() => import('./pages/Catalogo'))
const Projects = lazy(() => import('./pages/Projects'))
const Logistica = lazy(() => import('./pages/Logistica'))
const Invoices = lazy(() => import('./pages/Invoices'))

function PageLoading() {
  return <div className="page-placeholder">Cargando…</div>
}

// ── Theme ──────────────────────────────────────────────────────────
type Theme = 'dark' | 'light' | 'cyberpunk'

function useTheme() {
  const [theme, setThemeState] = useState<Theme>(() => {
    const saved = (localStorage.getItem('mc-theme') as Theme) || 'dark'
    // Aplicar sincrónicamente para evitar flash
    document.documentElement.setAttribute('data-theme', saved)
    return saved
  })

  const setTheme = (t: Theme) => {
    document.documentElement.setAttribute('data-theme', t)
    localStorage.setItem('mc-theme', t)
    setThemeState(t)
  }

  return { theme, setTheme }
}

function ThemeToggle({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  return (
    <div className="theme-toggle" role="group" aria-label="Seleccionar tema">
      <button
        type="button"
        className={`theme-btn${theme === 'light' ? ' active' : ''}`}
        onClick={() => setTheme('light')}
        title="Tema claro"
        aria-pressed={theme === 'light'}
      >
        ☀
      </button>
      <button
        type="button"
        className={`theme-btn${theme === 'dark' ? ' active' : ''}`}
        onClick={() => setTheme('dark')}
        title="Tema oscuro"
        aria-pressed={theme === 'dark'}
      >
        ◑
      </button>
      <button
        type="button"
        className={`theme-btn${theme === 'cyberpunk' ? ' active' : ''}`}
        onClick={() => setTheme('cyberpunk')}
        title="Tema cyberpunk"
        aria-pressed={theme === 'cyberpunk'}
      >
        ⚡
      </button>
    </div>
  )
}

// ── Sync Button ────────────────────────────────────────────────────
type SyncPhase = 'idle' | 'syncing' | 'done' | 'error'

function NavSyncButton() {
  const forceSyncAll = useMaestro(s => s.forceSyncAll)
  const apiReady = useMaestro(s => s.apiReady)
  const [phase, setPhase] = useState<SyncPhase>('idle')
  const [counts, setCounts] = useState({ pushed: 0, pulled: 0 })

  const handleSync = async () => {
    if (phase === 'syncing') return
    setPhase('syncing')
    try {
      const r = await forceSyncAll()
      setCounts({ pushed: r.pushed, pulled: r.pulled })
      setPhase(r.errors > 0 ? 'error' : 'done')
    } catch {
      setPhase('error')
    }
    setTimeout(() => setPhase('idle'), 4000)
  }

  const label = (() => {
    if (phase === 'syncing') return 'Sync…'
    if (phase === 'done') {
      const total = counts.pushed + counts.pulled
      return total === 0 ? 'Al día' : `↑${counts.pushed} ↓${counts.pulled}`
    }
    if (phase === 'error') return 'Error'
    return 'Sync'
  })()

  const title = (() => {
    if (phase === 'syncing') return 'Sincronizando datos…'
    if (phase === 'done') return `Listo — ↑${counts.pushed} subidos, ↓${counts.pulled} descargados`
    if (phase === 'error') return 'Error de sincronización — revisa la conexión'
    return 'Sincronización bidireccional: sube datos locales y descarga actualizaciones del servidor'
  })()

  return (
    <button
      type="button"
      className={`nav-sync-btn nav-sync-btn--${phase}${!apiReady ? ' nav-sync-btn--offline' : ''}`}
      onClick={handleSync}
      disabled={phase === 'syncing'}
      title={title}
    >
      <span
        className={phase === 'syncing' ? 'nav-sync-spin' : ''}
        style={{ display: 'inline-flex' }}
      >
        {phase === 'idle' && (
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M1 4v6h6" />
            <path d="M23 20v-6h-6" />
            <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10" />
            <path d="M3.51 15a9 9 0 0 0 14.85 3.36L23 14" />
          </svg>
        )}
        {phase === 'syncing' && (
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
          >
            <path d="M12 2a10 10 0 1 0 10 10" />
          </svg>
        )}
        {phase === 'done' && (
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        )}
        {phase === 'error' && (
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
        )}
      </span>
      <span className="nav-sync-label">{label}</span>
    </button>
  )
}

// ── App ────────────────────────────────────────────────────────────
type Page =
  | 'dashboard'
  | 'quotations'
  | 'maintenance'
  | 'clients'
  | 'catalogo'
  | 'projects'
  | 'logistica'
  | 'invoices'

// El header cambia de alto (en tablet/móvil el menú baja a su propia fila):
// publica su alto real en --header-h para que toasts y vistas de alto
// completo (Proyectos) se ubiquen debajo sin números fijos.
function useHeaderHeightVar() {
  const observer = useRef<ResizeObserver | null>(null)
  return useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect()
    if (!el) return
    const publish = () =>
      document.documentElement.style.setProperty('--header-h', `${el.offsetHeight}px`)
    publish()
    if (typeof ResizeObserver === 'undefined') return
    observer.current = new ResizeObserver(publish)
    observer.current.observe(el)
  }, [])
}

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const chatOpen = useChatStore(s => s.isOpen)
  const [currentPage, setCurrentPage] = useState<Page>('dashboard')
  const [invoicesQuotationId, setInvoicesQuotationId] = useState<string | undefined>(undefined)
  const [user, setUser] = useState<any>(null)
  const { theme, setTheme } = useTheme()
  const loadData = useMaestro(s => s.loadData)
  const criticalCount = useProjects(s => s.criticalCount)
  const headerRef = useHeaderHeightVar()
  const uiQueue = useUiActions(s => s.queue)

  useEffect(() => {
    const action = shiftUiAction()
    if (action) void openUiAction(action).then(page => page && setCurrentPage(page as Page))
  }, [uiQueue])

  useEffect(() => {
    const token = localStorage.getItem('authToken')
    const userData = localStorage.getItem('user')
    if (token && userData) {
      setIsAuthenticated(true)
      setUser(JSON.parse(userData))
      loadData()
      useProjects.getState().loadProjects()
    }
  }, [])

  const handleLoginSuccess = (_token: string) => {
    setIsAuthenticated(true)
    const userData = localStorage.getItem('user')
    if (userData) setUser(JSON.parse(userData))
    loadData()
    useProjects.getState().loadProjects()
  }

  const handleLogout = () => {
    api.logout()
    setIsAuthenticated(false)
    setUser(null)
    setCurrentPage('dashboard')
  }

  if (!isAuthenticated) {
    return <Login onLoginSuccess={handleLoginSuccess} />
  }

  const nav = (page: Page) => setCurrentPage(page)
  const cls = (page: Page) => `nav-btn${currentPage === page ? ' active' : ''}`

  return (
    <div className="app-container authenticated">
      <header className="app-header" ref={headerRef}>
        <div className="header-left">
          <h1>Maestro Comercial</h1>
        </div>

        <nav className="header-nav">
          <button type="button" className={cls('dashboard')} onClick={() => nav('dashboard')}>
            Dashboard
          </button>
          <button type="button" className={cls('quotations')} onClick={() => nav('quotations')}>
            Cotizaciones
          </button>
          <button type="button" className={cls('maintenance')} onClick={() => nav('maintenance')}>
            Mantenciones
          </button>
          <button type="button" className={cls('clients')} onClick={() => nav('clients')}>
            Clientes
          </button>
          <button type="button" className={cls('catalogo')} onClick={() => nav('catalogo')}>
            Maestro de Precios
          </button>
          <button type="button" className={cls('projects')} onClick={() => nav('projects')}>
            Proyectos
            {criticalCount > 0 && <span className="nav-badge">{criticalCount}</span>}
          </button>
          <button type="button" className={cls('logistica')} onClick={() => nav('logistica')}>
            Logística
          </button>
          <button type="button" className={cls('invoices')} onClick={() => nav('invoices')}>
            Facturas
          </button>
        </nav>

        <div className="header-right">
          <NavSyncButton />
          <ThemeToggle theme={theme} setTheme={setTheme} />
          <div className="user-info">
            <span className="user-name">{user?.name || 'Usuario'}</span>
            <span className={`user-role ${user?.role || 'user'}`}>{user?.role || 'user'}</span>
          </div>
          <button type="button" className="btn-logout" onClick={handleLogout}>
            Salir
          </button>
        </div>
      </header>

      <main className="app-main authenticated">
        <Suspense fallback={<PageLoading />}>
          {currentPage === 'dashboard' && <Dashboard />}
          {currentPage === 'quotations' && (
            <Quotations
              onNavigateToMaintenance={() => nav('maintenance')}
              onNavigateToInvoices={qid => {
                setInvoicesQuotationId(qid)
                nav('invoices')
              }}
            />
          )}
          {currentPage === 'maintenance' && (
            <Maintenance
              onNavigateToInvoices={qid => {
                setInvoicesQuotationId(qid)
                nav('invoices')
              }}
            />
          )}
          {currentPage === 'clients' && <Clients />}
          {currentPage === 'catalogo' && <Catalogo />}
          {currentPage === 'projects' && <Projects />}
          {currentPage === 'logistica' && <Logistica />}
          {currentPage === 'invoices' && (
            <Invoices
              initialQuotationId={invoicesQuotationId}
              onConsumeQuotationId={() => setInvoicesQuotationId(undefined)}
            />
          )}
        </Suspense>
      </main>
      <ToastHost />
      <ConfirmDialogHost />
      <button
        type="button"
        className="chat-launcher-btn"
        onClick={() => toggleChat()}
        aria-label="Abrir asistente de cotizaciones"
      >
        💬
      </button>
      {chatOpen && (
        <Suspense fallback={null}>
          <ChatPanel />
        </Suspense>
      )}
    </div>
  )
}

export default App
