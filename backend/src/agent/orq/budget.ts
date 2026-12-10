import { Pool } from 'pg'
import { env } from '../../config/env'

// US$ por millón de tokens [entrada, salida]. Es una estimación para los topes,
// no la factura del proveedor. Se ajusta al verificar precios (docs/ORQUESTACION.md).
const PRECIOS: Array<[RegExp, number, number]> = [
  [/opus/i, 5, 25],
  [/sonnet/i, 3, 15],
  [/haiku/i, 1, 5],
  [/gemini.*pro/i, 2, 12],
  [/gemini.*flash/i, 0.3, 2.5],
]
const MAS_CARO: [number, number] = [5, 25]

export function costUsd(model: string, tokensIn: number, tokensOut: number): number {
  const fila = PRECIOS.find(([re]) => re.test(model))
  const [entrada, salida] = fila ? [fila[1], fila[2]] : MAS_CARO
  return (tokensIn * entrada + tokensOut * salida) / 1_000_000
}

export async function monthSpendUsd(pool: Pool, now: Date = new Date()): Promise<number> {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(cost_usd), 0) AS total FROM agent_runs
      WHERE created_at >= date_trunc('month', $1::timestamptz AT TIME ZONE 'America/Santiago')
                          AT TIME ZONE 'America/Santiago'`,
    [now.toISOString()]
  )
  return Number(rows[0]?.total) || 0
}

export function monthStatus(spent: number): 'ok' | 'aviso' | 'agotado' {
  if (spent >= env.ORQ_MAX_MONTH_USD) return 'agotado'
  return spent >= env.ORQ_MAX_MONTH_USD * 0.8 ? 'aviso' : 'ok'
}
