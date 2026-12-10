import { httpError } from '../../utils/httpError'
import type { AgentContext, AgentTool, AgentToolResult } from '../types'

// Estas herramientas no cambian datos: piden al navegador abrir algo.

const PAGINAS = [
  'dashboard',
  'quotations',
  'maintenance',
  'clients',
  'catalogo',
  'projects',
  'logistica',
  'invoices',
]

async function buscar(ctx: AgentContext, columna: 'correlative' | 'id', valor: string) {
  const { rows } = await ctx.pool.query(
    `SELECT id, correlative, kind FROM quotations WHERE ${columna} = $1 AND deleted_at IS NULL`,
    [valor]
  )
  if (!rows[0]) throw httpError(`No existe la cotización ${valor}.`, 404)
  return rows[0] as { id: string; correlative: string; kind: string }
}

export const abrirPantallaTool: AgentTool = {
  name: 'abrir_pantalla',
  description: 'Lleva al usuario a una pantalla y, si se indica, abre una cotización.',
  parameters: {
    type: 'object',
    properties: {
      pagina: { type: 'string', enum: PAGINAS },
      correlativo: { type: 'string' },
    },
    required: ['pagina'],
  },
  kind: 'read',
  execute: async (args, ctx): Promise<AgentToolResult> => {
    let page = String(args.pagina)
    if (!PAGINAS.includes(page)) throw httpError(`Pantalla desconocida: ${page}`, 422)
    let id: string | undefined
    if (args.correlativo) {
      const q = await buscar(ctx, 'correlative', String(args.correlativo).trim())
      page = q.kind === 'maintenance' ? 'maintenance' : 'quotations'
      id = q.id
    }
    return {
      output: { abierta: page },
      summary: `Abrió ${args.correlativo ?? page}`,
      uiAction: { type: 'abrir', page, ...(id ? { id } : {}) },
    }
  },
}

export const generarPdfTool: AgentTool = {
  name: 'generar_pdf',
  description: 'Descarga en el navegador del usuario el PDF de una cotización.',
  parameters: {
    type: 'object',
    properties: {
      correlativo: { type: 'string', description: 'Si se omite, la abierta en pantalla.' },
    },
  },
  kind: 'read',
  execute: async (args, ctx): Promise<AgentToolResult> => {
    if (!args.correlativo && !ctx.quotationId) {
      throw httpError('No hay una cotización abierta ni se indicó cuál.', 422)
    }
    const q = args.correlativo
      ? await buscar(ctx, 'correlative', String(args.correlativo).trim())
      : await buscar(ctx, 'id', String(ctx.quotationId))
    return {
      output: { pdf: q.correlative },
      summary: `Preparó el PDF de ${q.correlative}`,
      uiAction: { type: 'pdf', quotationId: q.id },
    }
  },
}
