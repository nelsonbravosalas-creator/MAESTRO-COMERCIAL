import { Pool } from 'pg'
import { env } from '../../config/env'
import { logger } from '../../utils/logger'
import { callLlmWithTools, GeminiContent, GeminiPart, LlmToolTurn } from '../../services/llm'
import { scrubDeep, scrubPii } from '../../services/chatbotOps'
import { buildAgentSystemPrompt, executeToolCall, recordStepAudit } from '../loop'
import { defaultToolRegistry, ToolRegistry } from '../registry'
import type { PendingActionRef } from '../pendingActions'
import type { AgentContext } from '../types'
import { callRole, GatewayDownError } from './gateway'
import { CALL_TIMEOUT_MS } from './types'
import { costUsd, monthSpendUsd, monthStatus } from './budget'
import { AVISO_BASICO } from './mode'
import type { RunContextData, RunRow } from './runStore'
import type { RunStatus, UiAction } from './types'
import { informeDeRechazo, needsReview, reviewDraft } from './review'
import { planTask } from './planner'

// Un tramo de una tarea en segundo plano. El estado se guarda en agent_runs
// después de cada turno, así el tramo siguiente continúa sin repetir pasos.

// La función de Vercel vive 300 s: queda margen para guardar.
export const SEGMENT_BUDGET_MS = 270_000
const GEMINI_TIMEOUT_MS = 25_000

interface RunState {
  context: RunContextData
  pasos: string[]
  contents?: GeminiContent[]
  step?: number
  pending?: PendingActionRef[]
  uiActions?: UiAction[]
  degraded?: boolean
  /** Respuesta del ejecutor que aún falta revisar. */
  draft?: { reply: string; modelContent: GeminiContent }
}

export async function claimSegment(pool: Pool, runId: string): Promise<RunRow | null> {
  const { rows } = await pool.query(
    `UPDATE agent_runs SET status = 'running', lease_until = NOW() + INTERVAL '310 seconds'
      WHERE id = $1 AND status IN ('queued', 'running')
        AND (lease_until IS NULL OR lease_until < NOW())
      RETURNING *`,
    [runId]
  )
  return (rows[0] as RunRow | undefined) ?? null
}

function firstMessage(row: RunRow, pasos?: string[]): string {
  const plan = row.plan?.tipo === 'plan' ? row.plan : null
  const finales = pasos?.length ? pasos : (plan?.pasos ?? [])
  const respuestas = plan?.preguntas
    .filter(p => row.answers?.[p.id])
    .map(p => `- ${p.texto} ${row.answers![p.id]}`)
  return scrubPii(
    [
      row.instruction,
      ...(finales.length ? ['', 'Plan:', ...finales.map((p, i) => `${i + 1}. ${p}`)] : []),
      ...(respuestas?.length ? ['', 'Respuestas del usuario:', ...respuestas] : []),
    ].join('\n')
  )
}

// Gemini exige la firma de sus propias llamadas a herramientas: un historial
// hecho por otro modelo se le entrega como texto, con lo ya ejecutado.
// A-21: también en modo básico los resultados salen sin datos personales. Las
// llamadas del modelo (y su firma) quedan tal cual.
const sinDatosPersonales = (contents: GeminiContent[]): GeminiContent[] =>
  contents.map(c => ({
    role: c.role,
    parts: c.parts.map(p => {
      if (p.text && !p.thoughtSignature) return { ...p, text: scrubDeep(p.text) as string }
      if (!p.functionResponse) return p
      const response = scrubDeep(p.functionResponse.response) as Record<string, unknown>
      return { functionResponse: { ...p.functionResponse, response } }
    }),
  }))

function flattenForFallback(contents: GeminiContent[]): GeminiContent[] {
  const hechos: string[] = []
  for (const c of contents.slice(1)) {
    for (const p of c.parts) {
      if (p.functionCall) {
        hechos.push(`Llamada ${p.functionCall.name} ${JSON.stringify(p.functionCall.args ?? {})}`)
      }
      if (p.functionResponse) {
        hechos.push(
          `Resultado de ${p.functionResponse.name}: ${JSON.stringify(p.functionResponse.response)}`
        )
      }
    }
  }
  if (!hechos.length) return contents.slice(0, 1)
  const previo = `Pasos ya ejecutados (no los repitas):\n${scrubPii(hechos.join('\n'))}`
  return [{ role: 'user', parts: [...contents[0].parts, { text: previo }] }]
}

export async function runSegment(
  pool: Pool,
  runId: string,
  opts: { budgetMs?: number; registry?: ToolRegistry } = {}
): Promise<'continua' | 'terminada' | 'ocupada'> {
  const row = await claimSegment(pool, runId)
  if (!row) return 'ocupada'

  const registry = opts.registry ?? defaultToolRegistry
  const deadline = Date.now() + (opts.budgetMs ?? SEGMENT_BUDGET_MS)
  const state = row.state as RunState
  state.step ??= 0
  state.pending ??= []
  state.uiActions ??= []
  let cost = Number(row.cost_usd) || 0
  let unsaved = 0
  let retries = row.review_retries ?? 0
  let aviso: string | undefined

  const save = async () => {
    await pool.query(
      `UPDATE agent_runs SET state = $2::jsonb, cost_usd = cost_usd + $3,
              lease_until = NOW() + INTERVAL '310 seconds', updated_at = NOW()
        WHERE id = $1`,
      [runId, JSON.stringify(state), unsaved]
    )
    unsaved = 0
  }

  const finish = async (status: RunStatus, reply: string) => {
    if (state.pending!.length) {
      // Las propuestas vencen 15 minutos después de publicarse, no de crearse.
      await pool.query(
        `UPDATE agent_pending_actions SET expires_at = NOW() + INTERVAL '15 minutes'
          WHERE run_id = $1 AND status = 'pending' RETURNING id, expires_at`,
        [runId]
      )
      const expires_at = new Date(Date.now() + 15 * 60_000).toISOString()
      state.pending = state.pending!.map(a => ({ ...a, expires_at }))
    }
    await save()
    await pool.query(
      `UPDATE agent_runs SET status = $2, result = $3::jsonb, cost_usd = cost_usd + $4,
              lease_until = NULL, updated_at = NOW()
        WHERE id = $1 AND status <> 'cancelled'`,
      [
        runId,
        status,
        JSON.stringify({
          reply,
          aviso: state.degraded ? AVISO_BASICO : aviso,
          acciones_pendientes: state.pending!.length ? state.pending : undefined,
          ui_actions: state.uiActions!.length ? state.uiActions : undefined,
        }),
        0,
      ]
    )
  }

  const dropProposals = async () => {
    await pool.query(
      `UPDATE agent_pending_actions SET status = 'cancelled', resolved_at = NOW()
        WHERE run_id = $1 AND status = 'pending' RETURNING id`,
      [runId]
    )
    state.pending = []
    state.uiActions = []
  }

  const cancelled = async () => {
    const { rows } = await pool.query('SELECT status FROM agent_runs WHERE id = $1', [runId])
    return rows[0]?.status === 'cancelled'
  }

  try {
    const user = await pool.query('SELECT role FROM users WHERE id = $1', [row.user_id])
    const ctx: AgentContext = {
      pool,
      userId: row.user_id,
      userRole: user.rows[0]?.role,
      instruction: row.instruction,
      quotationId: state.context.quotationId,
      recentTurns: state.context.recentTurns ?? [],
      graphContext: state.context.graphContext ?? '',
      cubicadorContexto: state.context.cubicadorContexto,
      runId,
      model: env.AGENT_MODEL,
    }
    // Con respuestas del usuario, el planificador rehace los pasos una vez.
    if (!state.contents) {
      let pasos: string[] | undefined
      const preguntas = row.plan?.tipo === 'plan' ? row.plan.preguntas : []
      if (row.answers && preguntas.length) {
        try {
          const nuevo = await planTask(
            ctx,
            Object.fromEntries(
              preguntas.filter(p => row.answers![p.id]).map(p => [p.texto, row.answers![p.id]])
            )
          )
          const extra = costUsd(nuevo.model, nuevo.tokensIn, nuevo.tokensOut)
          cost += extra
          unsaved += extra
          if (nuevo.tipo === 'plan') pasos = nuevo.pasos
        } catch (error) {
          if (!(error instanceof GatewayDownError)) throw error
          logger.warn('Tarea del agente: no se pudo replanificar, sigue el plan inicial', { runId })
        }
      }
      state.contents = [{ role: 'user', parts: [{ text: firstMessage(row, pasos) }] }]
    }
    const system = buildAgentSystemPrompt(ctx)
    const tools = registry.toFunctionDeclarations(ctx.userRole)

    let calls = 0
    while (true) {
      if (await cancelled()) return 'terminada'
      if (!state.draft && (state.step! >= row.step_cap || cost >= Number(row.task_cap_usd))) {
        await save()
        await pool.query(
          `UPDATE agent_runs SET status = $2, result = $3::jsonb, cost_usd = cost_usd + $4,
                  lease_until = NULL, updated_at = NOW()
            WHERE id = $1 AND status <> 'cancelled'`,
          [
            runId,
            'budget_exhausted',
            JSON.stringify({ reply: 'La tarea llegó a su tope. Puedes continuarla.' }),
            0,
          ]
        )
        return 'terminada'
      }
      // Una llamada que no cabe en lo que queda pasa al tramo siguiente; la
      // primera de cada tramo siempre corre, para avanzar.
      const need = state.draft ? 2 * CALL_TIMEOUT_MS : CALL_TIMEOUT_MS
      if (Date.now() >= deadline || (calls > 0 && Date.now() + need > deadline)) {
        await save()
        await pool.query('UPDATE agent_runs SET lease_until = NULL WHERE id = $1', [runId])
        return 'continua'
      }

      if (state.draft) {
        const { reply, modelContent } = state.draft
        if (!state.degraded && needsReview({ reply, pending: state.pending! })) {
          const verdict = await reviewDraft({
            instruction: row.instruction,
            evidence: state.contents!.flatMap(c =>
              c.parts.flatMap(p => (p.functionResponse ? [p.functionResponse] : []))
            ),
            reply,
            pending: state.pending!.map(a => ({ tool: a.tool, summary: a.summary })),
          })
          calls += 2
          cost += verdict.costUsd
          unsaved += verdict.costUsd
          aviso = verdict.aviso
          if (!verdict.ok) {
            await dropProposals()
            delete state.draft
            if (retries === 0) {
              retries = 1
              await pool.query(
                'UPDATE agent_runs SET review_retries = review_retries + 1 WHERE id = $1',
                [runId]
              )
              const correccion = `La revisión rechazó tu resultado. Corrígelo y vuelve a proponer:\n${verdict.observaciones.join('\n')}`
              state.contents!.push(modelContent, { role: 'user', parts: [{ text: correccion }] })
              await save()
              continue
            }
            await finish('done', informeDeRechazo(verdict.observaciones))
            return 'terminada'
          }
        }
        delete state.draft
        await finish(state.pending!.length ? 'needs_input' : 'done', reply)
        return 'terminada'
      }

      if (!state.degraded && monthStatus(await monthSpendUsd(pool)) === 'agotado') {
        state.degraded = true
        state.contents = flattenForFallback(state.contents!)
      }

      let turn: LlmToolTurn & { model?: string }
      if (state.degraded) {
        turn = await callLlmWithTools(sinDatosPersonales(state.contents!), {
          model: env.AGENT_MODEL,
          systemInstruction: scrubPii(system),
          functionDeclarations: tools,
          timeoutMs: GEMINI_TIMEOUT_MS,
        })
      } else {
        try {
          turn = await callRole('executor', { system, contents: state.contents!, tools })
        } catch (error) {
          if (!(error instanceof GatewayDownError)) throw error
          logger.warn('Tarea del agente: pasarela caída, sigue en modo básico', { runId })
          state.degraded = true
          state.contents = flattenForFallback(state.contents!)
          continue
        }
      }
      const model = turn.model ?? env.AGENT_MODEL
      const turnCost = costUsd(model, turn.usage.tokensIn, turn.usage.tokensOut)
      cost += turnCost
      unsaved += turnCost

      calls++

      if (turn.functionCalls.length === 0) {
        state.draft = { reply: turn.text, modelContent: turn.modelContent }
        await save()
        continue
      }

      const responses: GeminiPart[] = []
      for (const call of turn.functionCalls) {
        if (await cancelled()) return 'terminada'
        const started = Date.now()
        const executed = await executeToolCall(call, ctx, registry)
        state.step!++
        state.pasos.push(executed.result.summary)
        if (executed.pending) state.pending!.push(executed.pending)
        if (executed.result.uiAction) state.uiActions!.push(executed.result.uiAction)
        await recordStepAudit(pool, runId, null, {
          idx: state.step!,
          tool: call.name,
          input: call.args,
          outputSummary: executed.result.output,
          durationMs: Date.now() - started,
          error: executed.error,
        })
        responses.push({
          functionResponse: {
            name: call.name,
            response: executed.result.output,
            ...(call.id ? { id: call.id } : {}),
          },
        })
      }
      state.contents!.push(turn.modelContent, { role: 'user', parts: responses })
      await save()
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error('Tarea del agente: error en el tramo', { runId, error: message })
    await finish('error', 'No se pudo completar la tarea. Intente de nuevo.')
    return 'terminada'
  }
}
