import { timingSafeEqual } from 'crypto'
import { waitUntil } from '@vercel/functions'
import { Router } from 'express'
import { Pool } from 'pg'
import { authMiddleware, AuthRequest } from '../middleware/auth'
import { validate } from '../middleware/validate'
import { uuidParams } from '../schemas/common'
import { runAnswersSchema } from '../schemas/agentRuns'
import { cancelRun, continueRun, getRun, setAnswers } from '../agent/orq/runStore'
import { kickRun, runAndChain } from '../agent/orq/chain'
import { logger } from '../utils/logger'
import { env } from '../config/env'

function secretOk(received: string | undefined): boolean {
  const expected = env.ORQ_INTERNAL_SECRET
  if (!expected || !received) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export const createAgentRunsRouter = (pool: Pool) => {
  const router = Router()
  const params = uuidParams('id')

  // Llamada interna entre tramos: sin sesión, autenticada con el secreto.
  router.post('/:id/segment', validate({ params }), (req, res) => {
    if (!secretOk(req.header('x-orq-secret'))) {
      return res.status(401).json({ error: 'No autorizado' })
    }
    waitUntil(runAndChain(pool, String(req.params.id)))
    return res.status(202).json({ ok: true })
  })

  router.use(authMiddleware)

  // Todas las rutas comprueban primero que la tarea sea del usuario (404 si no).
  const handle =
    (action: ((req: AuthRequest, userId: string) => Promise<boolean>) | null, kick: boolean) =>
    async (req: AuthRequest, res: import('express').Response) => {
      const userId = req.user?.id
      if (!userId) return res.status(401).json({ error: 'No autenticado' })
      const id = String(req.params.id)
      try {
        const run = await getRun(pool, id, userId)
        if (!run) return res.status(404).json({ error: 'Tarea no encontrada' })
        if (!action) {
          // Una tarea en curso cuyo tramo se detuvo se reanuda al consultarla.
          if (run.status === 'running' || run.status === 'queued') {
            if (Date.now() - new Date(run.updated_at).getTime() > 270_000) kickRun(pool, id)
          }
          return res.json({ run })
        }
        if (!(await action(req, userId))) {
          return res.status(409).json({ error: 'La tarea ya no admite esa acción' })
        }
        if (kick) kickRun(pool, id)
        return res.json({ run: await getRun(pool, id, userId) })
      } catch (error) {
        logger.error('Tareas del agente: error', {
          error: error instanceof Error ? error.message : String(error),
          runId: id,
        })
        return res.status(500).json({ error: 'No se pudo procesar la tarea' })
      }
    }

  router.get('/:id', validate({ params }), handle(null, false))
  router.post(
    '/:id/answers',
    validate({ params, body: runAnswersSchema }),
    handle((req, userId) => setAnswers(pool, String(req.params.id), userId, req.body.answers), true)
  )
  router.post(
    '/:id/continue',
    validate({ params }),
    handle((req, userId) => continueRun(pool, String(req.params.id), userId), true)
  )
  router.post(
    '/:id/cancel',
    validate({ params }),
    handle((req, userId) => cancelRun(pool, String(req.params.id), userId), false)
  )
  return router
}
