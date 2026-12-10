import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../gateway', () => {
  class GatewayDownError extends Error {}
  return { GatewayDownError, callRole: vi.fn() }
})
vi.mock('../../registry', () => ({
  defaultToolRegistry: {
    toFunctionDeclarations: () => [{ name: 'ver_cotizacion', description: 'ver', parameters: {} }],
  },
}))

import { callRole, GatewayDownError } from '../gateway'
import { planTask } from '../planner'
import type { AgentContext } from '../../types'

const mocked = callRole as unknown as ReturnType<typeof vi.fn>
const turn = (text: string) => ({
  text,
  functionCalls: [],
  modelContent: { role: 'model', parts: [] },
  usage: { tokensIn: 100, tokensOut: 20 },
  model: 'anthropic/claude-opus-5-5',
})
const ctx = {
  instruction: 'quita los viáticos de la cotización de Climatemp',
  userRole: 'admin',
  recentTurns: [],
  graphContext: '',
} as unknown as AgentContext
const plan = (n: number) =>
  JSON.stringify({
    tipo: 'plan',
    resumen: 'Quitar viáticos',
    pasos: ['Ver', 'Editar'],
    preguntas: Array.from({ length: n }, (_, i) => ({ texto: `¿Dato ${i}?`, opciones: ['a'] })),
  })

describe('planTask', () => {
  beforeEach(() => {
    mocked.mockReset()
  })

  it('devuelve directa para una consulta simple', async () => {
    mocked.mockResolvedValue(turn('{"tipo":"directa"}'))
    const r = await planTask(ctx)
    expect(r.tipo).toBe('directa')
    expect(r.tokensIn).toBe(100)
    expect(mocked.mock.calls[0][0]).toBe('planner')
    expect(mocked.mock.calls[0][1].system).toContain('ver_cotizacion')
    expect(mocked.mock.calls[0][1].tools).toBeUndefined()
  })

  it('recorta a 10 preguntas y les pone id', async () => {
    mocked.mockResolvedValue(turn('```json\n' + plan(14) + '\n```'))
    const r = await planTask(ctx)
    expect(r.tipo === 'plan' && r.preguntas.length).toBe(10)
    expect(r.tipo === 'plan' && r.preguntas[0].id).toBe('p1')
  })

  it('con respuestas no vuelve a preguntar', async () => {
    mocked.mockResolvedValue(turn(plan(3)))
    const r = await planTask(ctx, { p1: 'sí' })
    expect(r.tipo === 'plan' && r.preguntas).toEqual([])
  })

  it('reintenta una vez ante JSON inválido y luego lanza GatewayDownError', async () => {
    mocked.mockResolvedValue(turn('no es json'))
    await expect(planTask(ctx)).rejects.toBeInstanceOf(GatewayDownError)
    expect(mocked).toHaveBeenCalledTimes(2)
  })
})
