import { randomUUID } from 'crypto'
import { Pool } from 'pg'
import { env } from '../../config/env'
import type { Plan, RunStatus, RunView } from './types'

export interface RunContextData {
  quotationId?: string | null
  recentTurns: Array<{ role: 'user' | 'bot'; text: string }>
  graphContext: string
  cubicadorContexto?: string
}

export interface RunRow {
  id: string
  user_id: string
  instruction: string
  status: RunStatus
  plan: Plan | null
  answers: Record<string, string> | null
  state: Record<string, any>
  result: Partial<RunView> | null
  cost_usd: string | number
  task_cap_usd: string | number
  step_cap: number
  review_retries: number
  updated_at: Date | string
}

export const taskCaps = () => ({
  usd: env.ORQ_MAX_TASK_USD ?? 1,
  steps: env.ORQ_MAX_STEPS ?? 20,
})

export function toView(row: RunRow): RunView {
  return {
    id: row.id,
    status: row.status,
    plan: row.plan ?? undefined,
    pasos: row.state?.pasos ?? [],
    reply: row.result?.reply,
    aviso: row.result?.aviso,
    acciones_pendientes: row.result?.acciones_pendientes,
    ui_actions: row.result?.ui_actions,
    cost_usd: Number(row.cost_usd) || 0,
    updated_at: new Date(row.updated_at).toISOString(),
  }
}

export async function createRun(
  pool: Pool,
  input: {
    userId: string
    instruction: string
    model: string
    plan: Extract<Plan, { tipo: 'plan' }>
    context: RunContextData
    costUsd: number
  }
): Promise<RunView> {
  const caps = taskCaps()
  const status = input.plan.preguntas.length ? 'waiting_answers' : 'queued'
  const { rows } = await pool.query(
    `INSERT INTO agent_runs
       (id, user_id, instruction, status, model, plan, state, cost_usd, task_cap_usd, step_cap)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10)
     RETURNING *`,
    [
      randomUUID(),
      input.userId,
      input.instruction.slice(0, 4000),
      status,
      input.model,
      JSON.stringify(input.plan),
      JSON.stringify({ context: input.context, pasos: [] }),
      input.costUsd,
      caps.usd,
      caps.steps,
    ]
  )
  return toView(rows[0] as RunRow)
}

export async function getRunRow(pool: Pool, id: string, userId: string): Promise<RunRow | null> {
  const { rows } = await pool.query('SELECT * FROM agent_runs WHERE id = $1 AND user_id = $2', [
    id,
    userId,
  ])
  return (rows[0] as RunRow | undefined) ?? null
}

export async function getRun(pool: Pool, id: string, userId: string): Promise<RunView | null> {
  const row = await getRunRow(pool, id, userId)
  return row ? toView(row) : null
}

// Cada transición exige el estado de origen: un doble clic no la repite.
async function transition(pool: Pool, sql: string, params: unknown[]): Promise<boolean> {
  const { rowCount } = await pool.query(sql, params)
  return (rowCount ?? 0) > 0
}

export const setAnswers = (
  pool: Pool,
  id: string,
  userId: string,
  answers: Record<string, string>
) =>
  transition(
    pool,
    `UPDATE agent_runs SET status = 'queued', answers = $3::jsonb, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'waiting_answers' RETURNING id`,
    [id, userId, JSON.stringify(answers)]
  )

export const cancelRun = (pool: Pool, id: string, userId: string) =>
  transition(
    pool,
    `UPDATE agent_runs SET status = 'cancelled', lease_until = NULL, updated_at = NOW()
      WHERE id = $1 AND user_id = $2
        AND status IN ('planning', 'waiting_answers', 'queued', 'running') RETURNING id`,
    [id, userId]
  )

export const continueRun = (pool: Pool, id: string, userId: string) =>
  transition(
    pool,
    `UPDATE agent_runs SET status = 'queued', task_cap_usd = task_cap_usd + $3,
            step_cap = step_cap + $4, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'budget_exhausted' RETURNING id`,
    [id, userId, taskCaps().usd, taskCaps().steps]
  )
