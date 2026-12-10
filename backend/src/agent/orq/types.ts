import type { PendingActionRef } from '../pendingActions'

export interface Pregunta {
  id: string
  texto: string
  opciones: string[]
}

export type Plan =
  { tipo: 'directa' } | { tipo: 'plan'; resumen: string; pasos: string[]; preguntas: Pregunta[] }

export type UiAction =
  { type: 'abrir'; page: string; id?: string } | { type: 'pdf'; quotationId: string }

export type RunStatus =
  | 'planning'
  | 'waiting_answers'
  | 'queued'
  | 'running'
  | 'needs_input'
  | 'done'
  | 'budget_exhausted'
  | 'error'
  | 'cancelled'

export interface RunView {
  id: string
  status: RunStatus
  plan?: Plan
  pasos: string[]
  reply?: string
  aviso?: string
  acciones_pendientes?: PendingActionRef[]
  ui_actions?: UiAction[]
  cost_usd: number
  updated_at: string
}

/** Tope de cada llamada a un modelo por la pasarela. */
export const CALL_TIMEOUT_MS = 90_000
