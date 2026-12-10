import { describe, it, expect, vi, beforeEach } from 'vitest'
import express from 'express'
import request from 'supertest'

vi.mock('../../../config/env', () => ({
  env: { ORQ_INTERNAL_SECRET: 'secreto-de-prueba', JWT_SECRET: 'x'.repeat(32) },
}))
vi.mock('../runner', () => ({ runSegment: vi.fn() }))
vi.mock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => void p }))

import { runSegment } from '../runner'
import { runAndChain, kickRun } from '../chain'
import { createAgentRunsRouter } from '../../../api/agentRuns'
import { fakePool } from './fakePool'

const segment = runSegment as unknown as ReturnType<typeof vi.fn>
const flush = () => new Promise(r => setTimeout(r, 20))

function app() {
  const a = express()
  a.use('/api/chatbot/runs', createAgentRunsRouter(fakePool().pool))
  return a
}
const URL = '/api/chatbot/runs/11111111-1111-4111-8111-111111111111/segment'

describe('encadenado de tramos', () => {
  beforeEach(() => {
    segment.mockReset()
    delete process.env.VERCEL
  })

  it('/segment exige el secreto', async () => {
    segment.mockResolvedValue('terminada')
    expect((await request(app()).post(URL)).status).toBe(401)
    expect((await request(app()).post(URL).set('x-orq-secret', 'otro')).status).toBe(401)
    expect(segment).not.toHaveBeenCalled()
    const ok = await request(app()).post(URL).set('x-orq-secret', 'secreto-de-prueba')
    expect(ok.status).toBe(202)
    await flush()
    expect(segment).toHaveBeenCalledTimes(1)
  })

  it('mientras el tramo devuelva continua, encadena otro', async () => {
    segment.mockResolvedValueOnce('continua').mockResolvedValue('terminada')
    await runAndChain(fakePool().pool, 'r1')
    await flush()
    expect(segment).toHaveBeenCalledTimes(2)
  })

  it('en Vercel llama a su propio /segment con el secreto', async () => {
    process.env.VERCEL = '1'
    process.env.VERCEL_URL = 'app.example.com'
    const fetchMock = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    kickRun(fakePool().pool, 'r1')
    await flush()
    expect(fetchMock.mock.calls[0][0]).toBe('https://app.example.com/api/chatbot/runs/r1/segment')
    expect(fetchMock.mock.calls[0][1].headers['x-orq-secret']).toBe('secreto-de-prueba')
    vi.unstubAllGlobals()
  })
})
