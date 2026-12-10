import { describe, it, expect, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import jwt from 'jsonwebtoken'

vi.mock('../../agent/orq/chain', () => ({ kickRun: vi.fn() }))

import { createAgentRunsRouter } from '../agentRuns'
import { createRun } from '../../agent/orq/runStore'
import { kickRun } from '../../agent/orq/chain'
import { fakePool } from '../../agent/orq/__tests__/fakePool'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const auth = (id: string) =>
  `Bearer ${jwt.sign({ id, email: 't@t.cl', name: 'T', role: 'admin' }, process.env.JWT_SECRET!)}`

async function setup(preguntas = 1) {
  const db = fakePool()
  const run = await createRun(db.pool, {
    userId: U1,
    instruction: 'x',
    model: 'm',
    costUsd: 0,
    plan: {
      tipo: 'plan',
      resumen: 'r',
      pasos: ['a'],
      preguntas: Array.from({ length: preguntas }, (_, i) => ({
        id: `p${i + 1}`,
        texto: '?',
        opciones: [],
      })),
    },
    context: { recentTurns: [], graphContext: '' },
  })
  const app = express()
  app.use(express.json())
  app.use('/api/chatbot/runs', createAgentRunsRouter(db.pool))
  return { app, db, run, url: `/api/chatbot/runs/${run.id}` }
}

describe('/api/chatbot/runs', () => {
  it('un plan sin preguntas nace en cola; con preguntas espera respuestas', async () => {
    expect((await setup(0)).run.status).toBe('queued')
    expect((await setup(2)).run.status).toBe('waiting_answers')
  })

  it('una tarea ajena responde 404 en todas las rutas', async () => {
    const { app, url } = await setup()
    const h = auth(U2)
    expect((await request(app).get(url).set('Authorization', h)).status).toBe(404)
    for (const ruta of ['answers', 'continue', 'cancel']) {
      const res = await request(app)
        .post(`${url}/${ruta}`)
        .set('Authorization', h)
        .send({ answers: { p1: 'a' } })
      expect(res.status).toBe(404)
    }
  })

  it('responder pone en cola, recorta a 500 y un segundo envío da 409', async () => {
    const { app, db, run, url } = await setup()
    const send = () =>
      request(app)
        .post(`${url}/answers`)
        .set('Authorization', auth(U1))
        .send({ answers: { p1: 'a'.repeat(900) } })
    const first = await send()
    expect(first.status).toBe(200)
    expect(first.body.run.status).toBe('queued')
    expect((db.runs.get(run.id)!.answers as { p1: string }).p1).toHaveLength(500)
    expect(kickRun).toHaveBeenCalledWith(db.pool, run.id)
    expect((await send()).status).toBe(409)
  })

  it('consultar una tarea detenida la reanuda; una reciente no', async () => {
    const { app, db, run, url } = await setup(0)
    const get = () => request(app).get(url).set('Authorization', auth(U1))
    vi.mocked(kickRun).mockClear()
    await get()
    expect(kickRun).not.toHaveBeenCalled()
    db.runs.get(run.id)!.updated_at = new Date(Date.now() - 300_000)
    await get()
    expect(kickRun).toHaveBeenCalledTimes(1)
  })
})
