import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PlanCard } from '../PlanCard'
import type { RunView } from '../../api/api'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const run: RunView = {
  id: 'r1',
  status: 'waiting_answers',
  plan: {
    tipo: 'plan',
    resumen: 'Quitar los viáticos',
    pasos: ['Ver la cotización', 'Editar líneas'],
    preguntas: [
      { id: 'p1', texto: '¿Cuál cotización?', opciones: ['La abierta', 'La última'] },
      { id: 'p2', texto: '¿Estado final?', opciones: ['Enviada'] },
    ],
  },
  pasos: [],
  cost_usd: 0,
  updated_at: '2026-12-09T00:00:00Z',
}

const boton = () =>
  [...container.querySelectorAll('button')].find(b => b.textContent === 'Ejecutar plan')!
const radios = () => [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')]

describe('PlanCard', () => {
  it('muestra resumen, pasos, preguntas, opciones y Otro', () => {
    act(() =>
      root.render(<PlanCard run={run} busy={false} onSubmit={vi.fn()} onCancel={vi.fn()} />)
    )
    for (const t of [
      'Quitar los viáticos',
      'Editar líneas',
      '¿Cuál cotización?',
      'La última',
      'Otro',
    ]) {
      expect(container.textContent).toContain(t)
    }
  })

  it('exige responder todo y un doble clic envía una sola vez', () => {
    const onSubmit = vi.fn(() => new Promise<void>(() => {}))
    act(() =>
      root.render(<PlanCard run={run} busy={false} onSubmit={onSubmit} onCancel={vi.fn()} />)
    )
    expect(boton().disabled).toBe(true)
    act(() => radios()[0].click())
    expect(boton().disabled).toBe(true)
    // radios: p1 = [La abierta, La última, Otro], p2 = [Enviada, Otro]
    act(() => radios()[3].click())
    act(() => boton().click())
    act(() => boton().click())
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({ p1: 'La abierta', p2: 'Enviada' })
  })
})
