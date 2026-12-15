import {
  applyQuotationDuplicate,
  applyQuotationUpdate,
  fullQuotation,
  LOCKED_STATUSES,
} from '../../api/quotations'
import { scrubPii } from '../../services/chatbotOps'
import { httpError } from '../../utils/httpError'
import type { AgentContext, AgentTool, AgentToolResult } from '../types'

type Row = Record<string, unknown>
interface Cambio {
  linea_id: string
  cantidad?: number
  dias?: number
  precio_unitario?: number
  descripcion?: string
}

export async function cotizacionDe(args: Row, ctx: AgentContext) {
  const id = String(args.quotation_id || ctx.quotationId || '')
  if (!id) throw httpError('No hay una cotización abierta ni se indicó cuál.', 422)
  const q = await fullQuotation(ctx.pool, id)
  if (!q) throw httpError('La cotización no existe.', 404)
  return q
}

function lineasNuevas(lineas: Row[], args: Row): Row[] {
  const quitar = new Set((args.quitar as string[] | undefined) ?? [])
  const cambiar = new Map(((args.cambiar as Cambio[] | undefined) ?? []).map(c => [c.linea_id, c]))
  const ids = new Set(lineas.map(l => String(l.id)))
  const faltan = [...quitar, ...cambiar.keys()].filter(id => !ids.has(id))
  if (faltan.length) throw httpError(`Líneas inexistentes: ${faltan.join(', ')}`, 422)
  if (!quitar.size && !cambiar.size) throw httpError('Indique qué líneas quitar o cambiar.', 422)

  const numero = (v: unknown, actual: unknown) => {
    if (v === undefined || v === null) return actual
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0) throw httpError(`Valor no válido: ${String(v)}`, 422)
    return n
  }
  return lineas
    .filter(l => !quitar.has(String(l.id)))
    .map(l => {
      const c = cambiar.get(String(l.id))
      if (!c) return l
      return {
        ...l,
        description: c.descripcion?.trim() || l.description,
        quantity: numero(c.cantidad, l.quantity),
        days: numero(c.dias, l.days),
        unit_price: numero(c.precio_unitario, l.unit_price),
      }
    })
}

export const editarLineasTool: AgentTool = {
  name: 'editar_lineas_cotizacion',
  description:
    'Quita o cambia líneas existentes de una cotización o mantención. Los linea_id salen de ver_cotizacion.',
  parameters: {
    type: 'object',
    properties: {
      quotation_id: { type: 'string', description: 'Si se omite, la abierta en pantalla.' },
      quitar: { type: 'array', items: { type: 'string' } },
      cambiar: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            linea_id: { type: 'string' },
            cantidad: { type: 'number' },
            dias: { type: 'number' },
            precio_unitario: { type: 'number' },
            descripcion: { type: 'string' },
          },
          required: ['linea_id'],
        },
      },
    },
  },
  kind: 'write',
  describe: args => `Editar líneas de ${args.correlativo}: ${args.detalle}`,
  prepare: async (args, ctx) => {
    const q = await cotizacionDe(args, ctx)
    if (ctx.userRole !== 'admin' && LOCKED_STATUSES.includes(q.status)) {
      throw httpError(`La cotización está ${q.status} y no puede ser modificada.`, 403)
    }
    lineasNuevas(q.line_items, args)
    const nombre = (id: string) =>
      scrubPii(String(q.line_items.find((l: Row) => l.id === id)?.description ?? id))
    const detalle = [
      ...((args.quitar as string[] | undefined) ?? []).map(id => `quitar «${nombre(id)}»`),
      ...((args.cambiar as Cambio[] | undefined) ?? []).map(({ linea_id, ...c }) => {
        const campos = Object.entries(c).map(([k, v]) => `${k} ${v}`)
        return `«${nombre(linea_id)}»: ${campos.join(', ')}`
      }),
    ].join('; ')
    return { ...args, quotation_id: q.id, correlativo: q.correlative, version: q.version, detalle }
  },
  execute: async (args, ctx): Promise<AgentToolResult> => {
    const q = await cotizacionDe(args, ctx)
    const updated = await applyQuotationUpdate(
      ctx.pool,
      q.id,
      { ...q, version: args.version ?? q.version, line_items: lineasNuevas(q.line_items, args) },
      ctx.userRole
    )
    return {
      output: { actualizada: true, correlativo: q.correlative },
      summary: `Editó líneas de ${q.correlative}`,
      mutatedQuotation: updated,
    }
  },
}

export const versionarCotizacionTool: AgentTool = {
  name: 'versionar_cotizacion',
  description:
    'Crea una nueva versión (-V{n}) en borrador de una cotización, sin tocar la original.',
  parameters: {
    type: 'object',
    properties: {
      quotation_id: { type: 'string', description: 'Si se omite, la abierta en pantalla.' },
      motivo: { type: 'string', description: 'Motivo de la nueva versión.' },
    },
    required: ['motivo'],
  },
  kind: 'write',
  describe: args => `Nueva versión de ${args.correlativo} (motivo: ${args.motivo})`,
  prepare: async (args, ctx) => {
    const motivo = String(args.motivo ?? '').trim()
    if (!motivo) throw httpError('Indique el motivo de la nueva versión.', 422)
    const q = await cotizacionDe(args, ctx)
    return { quotation_id: q.id, correlativo: q.correlative, motivo }
  },
  execute: async (args, ctx): Promise<AgentToolResult> => {
    const q = await cotizacionDe(args, ctx)
    // Misma regla que generateVersionCorrelative del frontend. Incluye las
    // borradas: su correlativo sigue ocupado.
    const base = String(q.correlative).replace(/-V\d+$/i, '')
    const { rows } = await ctx.pool.query(
      'SELECT correlative FROM quotations WHERE correlative LIKE $1',
      [`${base}%`]
    )
    const max = rows.reduce((n: number, r: { correlative: string }) => {
      const m = r.correlative.slice(base.length).match(/^-V(\d+)$/i)
      return m ? Math.max(n, Number(m[1])) : n
    }, 0)
    const copy = await applyQuotationDuplicate(
      ctx.pool,
      q.id,
      { correlative: `${base}-V${max + 1}`, version_reason: String(args.motivo) },
      ctx.userId
    )
    return {
      output: { creada: true, correlativo: `${base}-V${max + 1}`, id: copy?.id },
      summary: `Creó la versión ${base}-V${max + 1}`,
      mutatedQuotation: copy,
    }
  },
}
