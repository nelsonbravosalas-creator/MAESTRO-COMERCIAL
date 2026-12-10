import { create } from 'zustand'
import type { UiAction } from '../api/api'
import { useMaestro } from './maestro-store'
import { confirmDialog, showToast } from './uiStore'

// Cosas que el asistente pide abrir o descargar. App las ejecuta (cambia de
// pantalla) y la página de cotizaciones o mantenciones consume `intent`.

export const useUiActions = create<{
  queue: UiAction[]
  intent: { id: string; pdf: boolean } | null
}>()(() => ({ queue: [], intent: null }))

export const pushUiActions = (actions?: UiAction[]) => {
  if (actions?.length) useUiActions.setState(s => ({ queue: [...s.queue, ...actions] }))
}

export function shiftUiAction(): UiAction | undefined {
  const [next, ...queue] = useUiActions.getState().queue
  if (next) useUiActions.setState({ queue })
  return next
}

/** Prepara la acción y devuelve la pantalla a mostrar; `null` = no se hace nada. */
export async function openUiAction(action: UiAction): Promise<string | null> {
  const id = action.type === 'pdf' ? action.quotationId : action.id
  if (!id) return action.type === 'abrir' ? action.page : null

  const find = () => useMaestro.getState().quotations.find(q => q.id === id)
  if (!find()) await useMaestro.getState().refreshAfterAgent()
  const target = find()
  if (!target) {
    showToast('No se encontró la cotización que pidió el asistente', 'error')
    return null
  }

  const { activeId, unsaved } = useMaestro.getState()
  if (unsaved && activeId && activeId !== id) {
    const ok = await confirmDialog(
      'Hay cambios sin guardar en la cotización abierta. ¿Cambiar de todos modos?',
      { confirmLabel: 'Cambiar', danger: true }
    )
    if (!ok) return null
  }
  if (useMaestro.getState().activeId !== id) useMaestro.getState().loadQuote(id)
  useUiActions.setState({ intent: { id, pdf: action.type === 'pdf' } })
  return target.kind === 'maintenance' ? 'maintenance' : 'quotations'
}
