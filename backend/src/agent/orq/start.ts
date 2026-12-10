import { Pool } from 'pg'
import { planTask } from './planner'
import { createRun } from './runStore'
import { costUsd } from './budget'
import { kickRun } from './chain'
import type { AgentContext } from '../types'
import type { RunView } from './types'

/** Planifica la instrucción. `null` = consulta simple, se contesta en la misma petición. */
export async function startTask(pool: Pool, ctx: AgentContext): Promise<RunView | null> {
  const plan = await planTask(ctx)
  if (plan.tipo === 'directa' || !ctx.userId) return null
  const { model, tokensIn, tokensOut, ...rest } = plan
  const run = await createRun(pool, {
    userId: ctx.userId,
    instruction: ctx.instruction,
    model,
    plan: rest,
    costUsd: costUsd(model, tokensIn, tokensOut),
    context: {
      quotationId: ctx.quotationId,
      recentTurns: ctx.recentTurns,
      graphContext: ctx.graphContext,
      cubicadorContexto: ctx.cubicadorContexto,
    },
  })
  if (run.status === 'queued') kickRun(pool, run.id)
  return run
}
