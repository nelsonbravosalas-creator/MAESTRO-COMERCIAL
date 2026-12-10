import { create } from 'zustand'
import { api, type RunView } from '../api/api'

// Seguimiento de la tarea activa del agente. El trabajo corre en el servidor:
// aquí solo se consulta cada 2 s, aunque el panel esté cerrado. El id se guarda
// para retomarlo al volver a abrir la app.

export const RUN_KEY = 'chat_run_id'
const POLL_MS = 2_000
const ACTIVE = ['planning', 'queued', 'running']
const FINISHED = ['needs_input', 'done', 'error', 'cancelled']

export const useRunStore = create<{ run: RunView | null; busy: boolean }>()(() => ({
  run: null,
  busy: false,
}))

let timer: ReturnType<typeof setTimeout> | null = null
let onFinished: (run: RunView) => void = () => {}

export const setRunFinishedHandler = (handler: (run: RunView) => void) => {
  onFinished = handler
}

function remember(id: string | null) {
  try {
    if (id) localStorage.setItem(RUN_KEY, id)
    else localStorage.removeItem(RUN_KEY)
  } catch {
    // entornos sin localStorage
  }
}

function stop() {
  if (timer) clearTimeout(timer)
  timer = null
}

function schedule(id: string) {
  stop()
  timer = setTimeout(() => void poll(id), POLL_MS)
}

/** Aplica el estado que llegó del servidor: sigue consultando, espera o cierra. */
export function trackRun(run: RunView) {
  if (FINISHED.includes(run.status)) {
    stop()
    remember(null)
    useRunStore.setState({ run: null })
    onFinished(run)
    return
  }
  remember(run.id)
  useRunStore.setState({ run })
  if (ACTIVE.includes(run.status)) schedule(run.id)
  else stop()
}

async function poll(id: string) {
  try {
    trackRun((await api.getRun(id)).run)
  } catch (error) {
    // 404: la tarea no existe o es de otra sesión. Cualquier otro fallo se reintenta.
    if ((error as { status?: number }).status === 404) {
      remember(null)
      useRunStore.setState({ run: null })
      return
    }
    schedule(id)
  }
}

export function watchRun(id: string) {
  remember(id)
  schedule(id)
}

export function resumeRun() {
  try {
    const id = localStorage.getItem(RUN_KEY)
    if (id && localStorage.getItem('authToken')) watchRun(id)
  } catch {
    // entornos sin localStorage
  }
}

async function act(call: () => Promise<{ run: RunView }>) {
  if (useRunStore.getState().busy) return
  useRunStore.setState({ busy: true })
  try {
    trackRun((await call()).run)
  } catch {
    // 409 u otro fallo: se vuelve a leer el estado real.
    const id = useRunStore.getState().run?.id
    if (id) schedule(id)
  } finally {
    useRunStore.setState({ busy: false })
  }
}

export const answerRun = (id: string, answers: Record<string, string>) =>
  act(() => api.answerRun(id, answers))
export const continueRun = (id: string) => act(() => api.continueRun(id))
export const cancelRun = (id: string) => act(() => api.cancelRun(id))

/** Quita de la vista una tarea que quedó en su tope. */
export function discardRun() {
  stop()
  remember(null)
  useRunStore.setState({ run: null })
}
