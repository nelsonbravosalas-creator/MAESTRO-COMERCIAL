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

import { callRole, GatewayDownError } from '../gateway'
import { needsReview, reviewDraft, AVISO_SIN_REVISION } from '../review'
import { runSegment } from '../runner'
import { createRun } from '../runStore'
import { ToolRegistry } from '../../registry'
import { fakePool } from './fakePool'

const orq = callRole as unknown as ReturnType<typeof vi.fn>
const usage = { tokensIn: 1, tokensOut: 1 }
const turn = (text: string, call?: string) => ({
  text,
  functionCalls: call ? [{ name: call, args: {}, id: 'c' }] : [],
  modelContent: {
    role: 'model',
    parts: call ? [{ functionCall: { name: call, args: {}, id: 'c' } }] : [{ text }],
  },
  usage,
  model: 'anthropic/claude-haiku-5-5',
})
const ok = () => turn('{"ok":true,"observaciones":[]}')
const no = (o: string) => turn(JSON.stringify({ ok: false, observaciones: [o] }))

describe('needsReview', () => {
  const sin = { pending: [] }
  it('solo con escrituras, montos o cantidades', () => {
    expect(needsReview({ reply: 'Hola, ¿en qué ayudo?', ...sin })).toBe(false)
    for (const reply of ['Son $ 120.000', 'Vale UF 3', 'Total 5000 CLP', 'Faltan 4 técnicos']) {
      expect(needsReview({ reply, ...sin })).toBe(true)
    }
    expect(
      needsReview({ reply: 'ok', pending: [{ id: 'a', tool: 't', summary: 's', expires_at: '' }] })
    ).toBe(true)
  })
})

describe('reviewDraft', () => {
  const input = { instruction: 'x', evidence: [], reply: 'Son $1.000', pending: [] }
  beforeEach(() => {
    orq.mockReset()
  })

  it('llama primero al revisor y después a control de calidad', async () => {
    orq.mockImplementation(async () => ok())
    expect((await reviewDraft(input)).ok).toBe(true)
    expect(orq.mock.calls.map(c => c[0])).toEqual(['reviewer', 'qa'])
  })

  it('si el revisor rechaza no gasta control de calidad', async () => {
    orq.mockResolvedValueOnce(no('el total no calza'))
    const r = await reviewDraft(input)
    expect(r).toMatchObject({ ok: false, observaciones: ['el total no calza'] })
    expect(orq).toHaveBeenCalledTimes(1)
  })

  it('si la revisión no responde deja pasar con aviso', async () => {
    orq.mockRejectedValue(new GatewayDownError('x'))
    const r = await reviewDraft(input)
    expect(r.ok).toBe(true)
    expect(r.aviso).toBe(AVISO_SIN_REVISION)
  })
})

describe('revisión dentro de una tarea', () => {
  function registry() {
    const r = new ToolRegistry()
    r.register({
      name: 'escribir',
      description: 'e',
      parameters: {},
      kind: 'write',
      execute: vi.fn(),
    })
    return r
  }
  async function run() {
    const db = fakePool()
    const created = await createRun(db.pool, {
      userId: 'u1',
      instruction: 'cambia',
      model: 'm',
      costUsd: 0,
      plan: { tipo: 'plan', resumen: 'r', pasos: [], preguntas: [] },
      context: { recentTurns: [], graphContext: '' },
    })
    await runSegment(db.pool, created.id, { registry: registry() })
    return { db, row: db.runs.get(created.id)! }
  }
  beforeEach(() => {
    orq.mockReset()
  })

  it('un rechazo devuelve la tarea al ejecutor y anula las propuestas anteriores', async () => {
    const executor = [turn('', 'escribir'), turn('v1'), turn('', 'escribir'), turn('v2')]
    const reviewer = [no('monto errado'), ok()]
    orq.mockImplementation(async (role: string) =>
      role === 'executor' ? executor.shift() : role === 'reviewer' ? reviewer.shift() : ok()
    )
    const { db, row } = await run()
    expect(row.status).toBe('needs_input')
    expect(row.result.reply).toBe('v2')
    expect(db.pending.map(a => a.status)).toEqual(['cancelled', 'pending'])
    expect(JSON.stringify(orq.mock.calls)).toContain('monto errado')
  })

  it('un segundo rechazo termina informando, sin propuestas', async () => {
    const executor = [turn('', 'escribir'), turn('v1'), turn('', 'escribir'), turn('v2')]
    orq.mockImplementation(async (role: string) =>
      role === 'executor' ? executor.shift() : no('sigue mal')
    )
    const { db, row } = await run()
    expect(row.status).toBe('done')
    expect(row.result.reply).toContain('sigue mal')
    expect(row.result.acciones_pendientes).toBeUndefined()
    expect(db.pending.every(a => a.status === 'cancelled')).toBe(true)
  })

  it('las propuestas vencen 15 minutos después de la revisión', async () => {
    const executor = [turn('', 'escribir'), turn('v1')]
    orq.mockImplementation(async (role: string) => {
      if (role === 'executor') return executor.shift()
      for (const a of db_ref!.pending) a.expires_at = new Date(0)
      return ok()
    })
    let db_ref: ReturnType<typeof fakePool> | undefined
    const db = fakePool()
    db_ref = db
    const created = await createRun(db.pool, {
      userId: 'u1',
      instruction: 'cambia',
      model: 'm',
      costUsd: 0,
      plan: { tipo: 'plan', resumen: 'r', pasos: [], preguntas: [] },
      context: { recentTurns: [], graphContext: '' },
    })
    await runSegment(db.pool, created.id, { registry: registry() })
    expect(db.pending[0].expires_at.getTime()).toBeGreaterThan(Date.now())
  })
})
