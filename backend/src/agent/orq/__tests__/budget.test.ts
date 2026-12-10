import { describe, it, expect, vi } from 'vitest'
import { Pool } from 'pg'

vi.mock('../../../config/env', () => ({ env: { ORQ_MAX_MONTH_USD: 30 } }))

import { costUsd, monthSpendUsd, monthStatus } from '../budget'

describe('presupuesto', () => {
  it('avisa al 80 % y se agota al 100 %', () => {
    expect(monthStatus(23.99)).toBe('ok')
    expect(monthStatus(24)).toBe('aviso')
    expect(monthStatus(30)).toBe('agotado')
  })

  it('calcula por modelo y un modelo desconocido nunca cuesta 0', () => {
    expect(costUsd('anthropic/claude-haiku-5-5', 1_000_000, 0)).toBe(1)
    expect(costUsd('anthropic/claude-opus-5-5', 0, 1_000_000)).toBe(25)
    expect(costUsd('desconocido', 1000, 1000)).toBe(
      costUsd('anthropic/claude-opus-5-5', 1000, 1000)
    )
  })

  it('suma el gasto del mes en curso', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ total: '12.5000' }] })
    const spent = await monthSpendUsd({ query } as unknown as Pool, new Date('2026-12-09'))
    expect(spent).toBe(12.5)
    expect(query.mock.calls[0][0]).toContain('America/Santiago')
  })
})
