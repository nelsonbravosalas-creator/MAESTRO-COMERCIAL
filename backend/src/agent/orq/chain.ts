import { waitUntil } from '@vercel/functions'
import { Pool } from 'pg'
import { env } from '../../config/env'
import { logger } from '../../utils/logger'
import { runSegment } from './runner'

// Encadena los tramos de una tarea desde el servidor, para que siga aunque se
// cierre el navegador. En Vercel cada tramo es una invocación nueva; en local
// corre en el mismo proceso.

const report = (runId: string) => (error: unknown) =>
  logger.error('Tarea del agente: no se pudo encadenar el tramo', {
    runId,
    error: error instanceof Error ? error.message : String(error),
  })

export async function runAndChain(pool: Pool, runId: string): Promise<void> {
  try {
    if ((await runSegment(pool, runId)) === 'continua') kickRun(pool, runId)
  } catch (error) {
    report(runId)(error)
  }
}

function selfUrl(): string | undefined {
  if (!process.env.VERCEL) return undefined
  // Las URL de preview están protegidas: en producción se usa el dominio público.
  const host =
    process.env.VERCEL_ENV === 'production'
      ? process.env.VERCEL_PROJECT_PRODUCTION_URL
      : process.env.VERCEL_URL
  return host ? `https://${host}` : undefined
}

export function kickRun(pool: Pool, runId: string): void {
  const base = selfUrl()
  const secret = env.ORQ_INTERNAL_SECRET
  const work =
    base && secret
      ? fetch(`${base}/api/chatbot/runs/${runId}/segment`, {
          method: 'POST',
          headers: { 'x-orq-secret': secret },
        }).then(res => {
          if (!res.ok) throw new Error(`/segment respondió ${res.status}`)
        })
      : runAndChain(pool, runId)
  const safe = work.catch(report(runId))
  if (process.env.VERCEL) waitUntil(safe)
}
