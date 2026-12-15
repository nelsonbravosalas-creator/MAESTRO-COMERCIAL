import { Pool } from 'pg'
import { env } from '../../config/env'
import { logger } from '../../utils/logger'
import { monthSpendUsd, monthStatus } from './budget'

export const AVISO_BASICO = 'Modo básico: sin planificador ni revisión'
export const AVISO_PRESUPUESTO = 'Has usado el 80 % del presupuesto mensual del asistente'

export interface ModoChat {
  mode: 'orq' | 'basico' | 'actual'
  aviso?: string
}

export async function resolveMode(pool: Pool): Promise<ModoChat> {
  if (!env.ORQ_ENABLED) return { mode: 'actual' }
  const basico: ModoChat = { mode: 'basico', aviso: AVISO_BASICO }
  if (!env.ORQ_GATEWAY_URL) return basico
  try {
    const estado = monthStatus(await monthSpendUsd(pool))
    if (estado === 'agotado') return basico
    return estado === 'aviso' ? { mode: 'orq', aviso: AVISO_PRESUPUESTO } : { mode: 'orq' }
  } catch (error) {
    logger.error('Orquestación: no se pudo leer el gasto del mes', {
      error: error instanceof Error ? error.message : String(error),
    })
    return basico
  }
}
