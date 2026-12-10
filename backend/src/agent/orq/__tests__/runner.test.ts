import { describe, it, expect, vi, beforeEach } from 'vitest'

const env = vi.hoisted(() => ({
  ORQ_MAX_STEPS: 20,
  ORQ_MAX_TASK_USD: 1,
  ORQ_MAX_MONTH_USD: 30,
  AGENT_MODEL: 'gemini-test',
}))
vi.mock('../../../config/env', () => ({ env }))
vi.mock('../gateway', () => {
  class GatewayDownError extends Error {}
  return { GatewayDownError, callRole: vi.fn() }
})
vi.mock('../../../services/llm', () => ({ callLlmWithTools: vi.fn() }))

import { callRole, GatewayDownError } from '../gateway'
import { callLlmWithTools } from '../../../services/llm'
import { runSegment } from '../runner'
import { createRun, cancelRun, continueRun } from '../runStore'
import { ToolRegistry } from '../../registry'
import { fakePool } from './fakePool'

const orq = callRole as unknown as ReturnType<typeof vi.fn>
const gemini = callLlmWithTools as unknown as ReturnType<typeof vi.fn>
const usage = { tokensIn: 10, tokensOut: 10 }
const llama = (name = 'leer') => ({
  text: '',
  functionCalls: [{ name, args: {}, id: 'c1' }],
  modelContent: { role: 'model', parts: [{ functionCall: { name, args: {}, id: 'c1' } }] },
  usage,
  model: 'anthropic/claude-haiku-5-5',
})
const final = (text = 'Listo.') => ({
  text,
  functionCalls: [],
  modelContent: { role: 'model', parts: [{ text }] },
  usage,
  model: 'anthropic/claude-haiku-5-5',
})

const leer = vi.fn(async (): Promise<{ output: Record<string, unknown>; summary: string }> => ({
  output: { ok: true },
  summary: 'Leyó datos',
}))

function registry() {
  const r = new ToolRegistry()
  r.register({
    name: 'leer',
    description: 'lee',
    parameters: {},
    kind: 'read',
    execute: leer,
  })
  r.register({
    name: 'escribir',
    description: 'escribe',
    parameters: {},
    kind: 'write',
    execute: vi.fn(),
  })
  return r
}

async function setup(opts: { monthSpend?: number } = {}) {
  const db = fakePool(opts)
  const run = await createRun(db.pool, {
    userId: 'u1',
    instruction: 'haz algo',
    model: 'm',
    costUsd: 0,
    plan: { tipo: 'plan', resumen: 'r', pasos: ['a'], preguntas: [] },
    context: { recentTurns: [], graphContext: '' },
  })
  return { db, id: run.id, row: () => db.runs.get(run.id)! }
}
const go = (db: ReturnType<typeof fakePool>, id: string, budgetMs?: number) =>
  runSegment(db.pool, id, { registry: registry(), budgetMs })

describe('runSegment', () => {
  beforeEach(() => {
    orq.mockReset()
    gemini.mockReset()
    leer.mockClear()
  })

  it('ejecuta herramientas y termina con la respuesta', async () => {
    orq.mockResolvedValueOnce(llama()).mockResolvedValue(final())
    const { db, id, row } = await setup()
    expect(await go(db, id)).toBe('terminada')
    expect(row().status).toBe('done')
    expect(row().result.reply).toBe('Listo.')
    expect(row().state.pasos).toEqual(['Leyó datos'])
    expect(row().cost_usd).toBeGreaterThan(0)
    expect(db.steps).toHaveLength(1)
  })

  it('dos tramos a la vez: solo uno ejecuta', async () => {
    orq.mockResolvedValueOnce(llama()).mockResolvedValue(final())
    const { db, id } = await setup()
    const [a, b] = await Promise.all([go(db, id), go(db, id)])
    expect([a, b].sort()).toEqual(['ocupada', 'terminada'])
    expect(leer).toHaveBeenCalledTimes(1)
  })

  it('al agotar el tiempo guarda y el siguiente tramo no repite', async () => {
    orq.mockImplementationOnce(async () => {
      await new Promise(r => setTimeout(r, 30))
      return llama()
    })
    orq.mockResolvedValue(final())
    const { db, id, row } = await setup()
    expect(await go(db, id, 10)).toBe('continua')
    expect(row().status).toBe('running')
    expect(row().lease_until).toBeNull()
    expect(await go(db, id)).toBe('terminada')
    expect(leer).toHaveBeenCalledTimes(1)
  })

  it('una escritura queda pendiente y la tarea pide confirmación', async () => {
    orq.mockResolvedValueOnce(llama('escribir')).mockResolvedValue(final('Queda pendiente.'))
    const { db, id, row } = await setup()
    await go(db, id)
    expect(row().status).toBe('needs_input')
    expect(row().result.acciones_pendientes).toHaveLength(1)
  })

  it('para en el tope de pasos y continuar suma otro', async () => {
    orq.mockResolvedValue(llama())
    const { db, id, row } = await setup()
    await go(db, id)
    expect(row().status).toBe('budget_exhausted')
    expect(leer).toHaveBeenCalledTimes(20)
    await continueRun(db.pool, id, 'u1')
    expect(row().step_cap).toBe(40)
    orq.mockResolvedValue(final())
    await go(db, id)
    expect(row().status).toBe('done')
  })

  it('para en el tope de costo', async () => {
    orq.mockResolvedValue({ ...llama(), usage: { tokensIn: 2_000_000, tokensOut: 0 } })
    const { db, id, row } = await setup()
    await go(db, id)
    expect(row().status).toBe('budget_exhausted')
    expect(leer).toHaveBeenCalledTimes(1)
  })

  it('si la pasarela cae a mitad sigue con Gemini, sin repetir y avisando', async () => {
    orq.mockResolvedValueOnce(llama()).mockRejectedValue(new GatewayDownError('caída'))
    gemini.mockResolvedValue(final('Terminado en básico.'))
    const { db, id, row } = await setup()
    await go(db, id)
    expect(row().status).toBe('done')
    expect(row().result.aviso).toContain('Modo básico')
    expect(leer).toHaveBeenCalledTimes(1)
    const enviado = JSON.stringify(gemini.mock.calls[0][0])
    expect(enviado).toContain('leer')
    expect(enviado).not.toContain('functionCall')
  })

  it('con el mes agotado el resto corre en modo básico', async () => {
    gemini.mockResolvedValue(final())
    const { db, id, row } = await setup({ monthSpend: 30 })
    await go(db, id)
    expect(orq).not.toHaveBeenCalled()
    expect(row().result.aviso).toContain('Modo básico')
  })

  it('cancelar detiene antes del paso siguiente', async () => {
    const { db, id, row } = await setup()
    orq.mockImplementation(async () => {
      await cancelRun(db.pool, id, 'u1')
      return llama()
    })
    await go(db, id)
    expect(row().status).toBe('cancelled')
    expect(leer).not.toHaveBeenCalled()
  })
  it('sin tiempo para revisar guarda el borrador y revisa en el tramo siguiente', async () => {
    orq.mockResolvedValueOnce(llama('escribir')).mockResolvedValueOnce(final('Queda pendiente.'))
    orq.mockResolvedValue(final('{"ok":true,"observaciones":[]}'))
    const { db, id, row } = await setup()
    expect(await go(db, id, 150_000)).toBe('continua')
    expect(orq.mock.calls.map(c => c[0])).toEqual(['executor', 'executor'])
    expect(await go(db, id, 270_000)).toBe('terminada')
    expect(orq.mock.calls.map(c => c[0])).toEqual(['executor', 'executor', 'reviewer', 'qa'])
    expect(row().status).toBe('needs_input')
    expect(row().result.reply).toBe('Queda pendiente.')
  })

  it('en modo básico los resultados van sin datos personales', async () => {
    leer.mockResolvedValueOnce({
      output: { nota: 'ana@x.cl', venta_neta: '912345678.00' },
      summary: 'Leyó datos',
    })
    orq.mockRejectedValue(new GatewayDownError('caída'))
    gemini.mockResolvedValueOnce(llama()).mockResolvedValue(final())
    const { db, id } = await setup()
    await go(db, id)
    const enviado = JSON.stringify(gemini.mock.calls[1][0])
    expect(enviado).not.toContain('ana@x.cl')
    expect(enviado).toContain('912345678.00')
  })
})
