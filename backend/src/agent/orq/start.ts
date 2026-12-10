import { Pool } from 'pg'
import { planTask } from './planner'
import { createRun } from './runStore'
import { costUsd } from './budget'
import { kickRun } from './chain'
import { informeDeRechazo, needsReview, reviewDraft } from './review'
import type { AgentContext, AgentRunResult } from '../types'
import type { RunView } from './types'

/** Planifica la instrucción. Una consulta simple se contesta en la misma petición; solo vuelve su costo. */
// El chat responde dentro de una sola invocación: cada llamada tiene menos margen.
const REQUEST_CALL_MS = 45_000

export async function startTask(
  pool: Pool,
  ctx: AgentContext
): Promise<{ run?: RunView; plannerCostUsd: number }> {
  const plan = await planTask(ctx, undefined, REQUEST_CALL_MS)
  const { model, tokensIn, tokensOut, ...rest } = plan
  const plannerCostUsd = costUsd(model, tokensIn, tokensOut)
  if (rest.tipo === 'directa' || !ctx.userId) return { plannerCostUsd }
  const run = await createRun(pool, {
    userId: ctx.userId,
    instruction: ctx.instruction,
    model,
    plan: rest,
    costUsd: plannerCostUsd,
    context: {
      quotationId: ctx.quotationId,
      recentTurns: ctx.recentTurns,
      graphContext: ctx.graphContext,
      cubicadorContexto: ctx.cubicadorContexto,
    },
  })
  if (run.status === 'queued') kickRun(pool, run.id)
  return { run, plannerCostUsd }
}

/** Revisa una respuesta directa y anota el costo en su registro. */
export async function checkDirect(
  pool: Pool,
  instruction: string,
  result: AgentRunResult,
  plannerCostUsd: number
): Promise<{ result: AgentRunResult; aviso?: string }> {
  let checked = result
  let aviso: string | undefined
  let cost = plannerCostUsd
  const pending = result.acciones_pendientes ?? []
  if (needsReview({ reply: result.reply, pending })) {
    const verdict = await reviewDraft(
      { instruction, evidence: result.steps, reply: result.reply, pending },
      REQUEST_CALL_MS
    )
    cost += verdict.costUsd
    aviso = verdict.aviso
    if (!verdict.ok) {
      await pool.query(
        `UPDATE agent_pending_actions SET status = 'cancelled', resolved_at = NOW()
          WHERE run_id = $1 AND status = 'pending' RETURNING id`,
        [result.runId]
      )
      checked = {
        ...result,
        reply: informeDeRechazo(verdict.observaciones),
        acciones_pendientes: undefined,
        ui_actions: undefined,
      }
    }
  }
  await pool.query('UPDATE agent_runs SET cost_usd = cost_usd + $2 WHERE id = $1', [
    result.runId,
    cost,
  ])
  return { result: checked, aviso }
}
