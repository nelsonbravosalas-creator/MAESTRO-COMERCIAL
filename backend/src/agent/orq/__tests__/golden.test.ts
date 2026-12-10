import { describe, it, expect, vi, beforeEach } from 'vitest'

const env = vi.hoisted(() => ({
  ORQ_MAX_STEPS: 20,
  ORQ_MAX_TASK_USD: 5,
  ORQ_MAX_MONTH_USD: 30,
  AGENT_MODEL: 'gemini-test',
}))
vi.mock('../../../config/env', () => ({ env }))
vi.mock('../gateway', () => {
  class GatewayDownError extends Error {}
  return { GatewayDownError, callRole: vi.fn() }
})
vi.mock('../../../services/llm', () => ({ callLlmWithTools: vi.fn() }))

import { callRole } from '../gateway'
import { startTask } from '../start'
import { setAnswers } from '../runStore'
import { runSegment } from '../runner'
import { ToolRegistry } from '../../registry'
import type { AgentContext } from '../../types'
import { fakePool } from './fakePool'

const orq = callRole as unknown as ReturnType<typeof vi.fn>
const usage = { tokensIn: 100, tokensOut: 50 }
const text = (t: string) => ({
  text: t,
  functionCalls: [],
  modelContent: { role: 'model', parts: [{ text: t }] },
  usage,
  model: 'anthropic/claude-haiku-5-5',
})
const call = (name: string) => ({
  text: '',
  functionCalls: [{ name, args: { dias: 3 }, id: 'c1' }],
  modelContent: { role: 'model', parts: [{ functionCall: { name, args: {}, id: 'c1' } }] },
  usage,
  model: 'anthropic/claude-haiku-5-5',
})
const plan = (pasos: string[], preguntas: string[] = []) =>
  text(
    JSON.stringify({
      tipo: 'plan',
      resumen: 'Cotizar mantención',
      pasos,
      preguntas: preguntas.map(t => ({ texto: t, opciones: ['3', '5'] })),
    })
  )

function registry() {
  const r = new ToolRegistry()
  r.register({
    name: 'crear_cotizacion',
    description: 'c',
    parameters: {},
    kind: 'write',
    execute: vi.fn(),
  })
  return r
}

describe('Golden set orquestado', () => {
  beforeEach(() => {
    orq.mockReset()
  })

  it('pregunta lo que falta, replanifica con la respuesta, revisa y deja la propuesta', async () => {
    const db = fakePool()
    const planner = [plan(['Crear'], ['¿Cuántos días?']), plan(['Crear cotización de 3 días'])]
    const executor = [call('crear_cotizacion'), text('Propuse la cotización de 3 días.')]
    orq.mockImplementation(async (role: string) => {
      if (role === 'planner') return planner.shift()
      if (role === 'executor') return executor.shift()
      return text('{"ok":true,"observaciones":[]}')
    })
    const ctx = {
      pool: db.pool,
      userId: 'u1',
      userRole: 'admin',
      instruction: 'cotiza la mantención',
      quotationId: null,
      recentTurns: [],
      graphContext: '',
    } as unknown as AgentContext

    const { run } = await startTask(db.pool, ctx)
    expect(run!.status).toBe('waiting_answers')

    await setAnswers(db.pool, run!.id, 'u1', { p1: '3' })
    await runSegment(db.pool, run!.id, { registry: registry() })

    const row = db.runs.get(run!.id)!
    expect(row.status).toBe('needs_input')
    expect(row.result.acciones_pendientes).toHaveLength(1)
    const roles = orq.mock.calls.map(c => c[0])
    expect(roles).toEqual(['planner', 'planner', 'executor', 'executor', 'reviewer', 'qa'])
    expect(JSON.stringify(orq.mock.calls[2][1].contents)).toContain('Crear cotización de 3 días')
    expect(orq.mock.calls[1][1].system).toContain('¿Cuántos días?')
  })
})
