import { applyQuotationStatus, fullQuotation } from '../../api/quotations'
import { applyInvoiceStatus } from '../../api/invoices'
import { quotationStatusSchema } from '../../schemas/quotations'
import { invoiceStatusSchema } from '../../schemas/invoices'
import { httpError } from '../../utils/httpError'
import type { AgentTool, AgentToolResult } from '../types'
import { cotizacionDe } from './lineasTool'

const ROLES = ['admin', 'manager']

export const cambiarEstadoCotizacionTool: AgentTool = {
  name: 'cambiar_estado_cotizacion',
  description:
    'Cambia el estado de una cotización o mantención. Estados: Borrador, Emitida, Enviada, Adjudicada, Perdida, Anulada, Cerrada.',
  parameters: {
    type: 'object',
    properties: {
      quotation_id: { type: 'string', description: 'Si se omite, la abierta en pantalla.' },
      status: { type: 'string' },
      oper_state: { type: 'string' },
    },
    required: ['status'],
  },
  kind: 'write',
  roles: ROLES,
  describe: args => `Cambiar ${args.correlativo} de ${args.estado_actual} a ${args.status}`,
  prepare: async (args, ctx) => {
    const ok = quotationStatusSchema.safeParse(args)
    if (!ok.success) throw httpError(`Estado no válido: ${String(args.status)}`, 422)
    const q = await cotizacionDe(args, ctx)
    return { ...args, quotation_id: q.id, correlativo: q.correlative, estado_actual: q.status }
  },
  execute: async (args, ctx): Promise<AgentToolResult> => {
    const id = String(args.quotation_id)
    const row = await applyQuotationStatus(ctx.pool, id, {
      status: String(args.status),
      oper_state: args.oper_state as string | undefined,
    })
    if (!row) throw httpError('La cotización no existe.', 404)
    return {
      output: { actualizada: true, estado: row.status },
      summary: `Cambió el estado a ${row.status}`,
      mutatedQuotation: await fullQuotation(ctx.pool, id),
    }
  },
}

export const cambiarEstadoFacturaTool: AgentTool = {
  name: 'cambiar_estado_factura',
  description: 'Cambia el estado de una factura. El invoice_id sale de consultar_facturas.',
  parameters: {
    type: 'object',
    properties: { invoice_id: { type: 'string' }, status: { type: 'string' } },
    required: ['invoice_id', 'status'],
  },
  kind: 'write',
  roles: ROLES,
  describe: args => `Cambiar la factura ${args.folio ?? args.invoice_id} a ${args.status}`,
  prepare: async (args, ctx) => {
    if (!args.invoice_id || !invoiceStatusSchema.safeParse(args).success) {
      throw httpError(`Estado de factura no válido: ${String(args.status)}`, 422)
    }
    const { rows } = await ctx.pool.query(
      'SELECT * FROM invoices WHERE id = $1 AND deleted_at IS NULL',
      [args.invoice_id]
    )
    if (!rows[0]) throw httpError('La factura no existe.', 404)
    return { invoice_id: args.invoice_id, status: args.status, folio: rows[0].number }
  },
  execute: async (args, ctx): Promise<AgentToolResult> => {
    const row = await applyInvoiceStatus(ctx.pool, String(args.invoice_id), {
      status: String(args.status),
    })
    if (!row) throw httpError('La factura no existe.', 404)
    return {
      output: { actualizada: true, estado: row.status },
      summary: `Cambió la factura a ${row.status}`,
    }
  },
}
