import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Pool } from 'pg'

const env = vi.hoisted(() => ({
  ORQ_ENABLED: false,
  ORQ_GATEWAY_URL: undefined as string | undefined,
  ORQ_MAX_MONTH_USD: 30,
}))
vi.mock('../../../config/env', () => ({ env }))

import { resolveMode, AVISO_BASICO, AVISO_PRESUPUESTO } from '../mode'

const poolWith = (total: number) =>
  ({ query: vi.fn().mockResolvedValue({ rows: [{ total }] }) }) as unknown as Pool

describe('resolveMode', () => {
  beforeEach(() => {
    env.ORQ_ENABLED = true
    env.ORQ_GATEWAY_URL = 'https://gw.example.com/v1'
  })

  it('apagado: comportamiento actual sin consultar la base', async () => {
    env.ORQ_ENABLED = false
    const pool = poolWith(0)
    expect(await resolveMode(pool)).toEqual({ mode: 'actual' })
    expect(pool.query).not.toHaveBeenCalled()
  })

  it('sin pasarela o con el mes agotado usa modo básico y avisa', async () => {
    env.ORQ_GATEWAY_URL = undefined
    expect(await resolveMode(poolWith(0))).toEqual({ mode: 'basico', aviso: AVISO_BASICO })
    env.ORQ_GATEWAY_URL = 'https://gw.example.com/v1'
    expect(await resolveMode(poolWith(30))).toEqual({ mode: 'basico', aviso: AVISO_BASICO })
  })

  it('con el 80 % gastado sigue orquestando y avisa', async () => {
    expect(await resolveMode(poolWith(24))).toEqual({ mode: 'orq', aviso: AVISO_PRESUPUESTO })
    expect(await resolveMode(poolWith(1))).toEqual({ mode: 'orq' })
  })

  it('si no puede leer el gasto no arriesga: modo básico', async () => {
    const pool = { query: vi.fn().mockRejectedValue(new Error('sin tabla')) } as unknown as Pool
    expect((await resolveMode(pool)).mode).toBe('basico')
  })
})
