import { dashboardQueries } from '../../api/dashboard'
import { scrubPii } from '../../services/chatbotOps'
import { httpError } from '../../utils/httpError'
import type { AgentContext, AgentTool, AgentToolResult } from '../types'

const MAX_FILAS = 20
type Args = Record<string, unknown>

// A-21: ningún texto sale con RUT, correo o teléfono. Los identificadores no se
// tocan: sus dígitos pueden parecer un teléfono.
function limpiar(value: unknown, key = ''): unknown {
  if (typeof value === 'string') return /(^|_)id$/.test(key) ? value : scrubPii(value)
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (Array.isArray(value)) return value.slice(0, MAX_FILAS).map(v => limpiar(v))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, limpiar(v, k)]))
  }
  return value
}

/** Lista con filtros por cliente y estado, con tope de filas y aviso de lo omitido. */
async function listar(
  ctx: AgentContext,
  args: Args,
  opts: { select: string; where: string; estado: string; order: string; nombre: string }
): Promise<AgentToolResult> {
  const where = [opts.where]
  const params: unknown[] = []
  if (args.cliente) {
    params.push(`%${String(args.cliente).trim()}%`)
    where.push(`c.name ILIKE $${params.length}`)
  }
  if (args.estado) {
    params.push(String(args.estado))
    where.push(`${opts.estado} = $${params.length}`)
  }
  const limite = Math.min(MAX_FILAS, Math.max(1, Math.trunc(Number(args.limite)) || MAX_FILAS))
  const { rows } = await ctx.pool.query(
    `SELECT ${opts.select}, COUNT(*) OVER()::int AS total_filas
      ${where.join(' AND ')}
      ORDER BY ${opts.order} LIMIT ${limite}`,
    params
  )
  const total = Number(rows[0]?.total_filas ?? rows[0]?.total ?? rows.length)
  const filas = rows.map(({ total_filas: _total, ...r }) => limpiar(r))
  return {
    output: { filas, omitidas: Math.max(0, total - rows.length) },
    summary: `Consultó ${filas.length} ${opts.nombre}`,
  }
}

const filtros = (estados: string) => ({
  type: 'object',
  properties: {
    cliente: { type: 'string', description: 'Parte del nombre del cliente.' },
    estado: { type: 'string', description: estados },
    limite: { type: 'number', description: 'Máximo 20.' },
  },
})

const cotizaciones = (nombre: string, kind: string) => (args: Args, ctx: AgentContext) =>
  listar(ctx, args, {
    nombre,
    select: `q.id, q.correlative AS correlativo, c.name AS cliente, q.status AS estado,
      q.date AS fecha, q.ref AS referencia, t.venta_neta`,
    where: `FROM quotations q
      LEFT JOIN clients c ON c.id = q.client_id
      LEFT JOIN v_quotation_totals t ON t.quotation_id = q.id
      WHERE q.deleted_at IS NULL AND q.kind ${kind}`,
    estado: 'q.status',
    order: 'q.date DESC',
  })

const ESTADOS_COTIZACION = 'Borrador, Emitida, Enviada, Adjudicada, Perdida, Anulada o Cerrada.'

export const buscarCotizacionesTool: AgentTool = {
  name: 'buscar_cotizaciones',
  description: 'Busca cotizaciones de proyectos por cliente o estado, con su monto neto.',
  parameters: filtros(ESTADOS_COTIZACION),
  kind: 'read',
  execute: cotizaciones('cotizaciones', "!= 'maintenance'"),
}

export const consultarMantencionesTool: AgentTool = {
  name: 'consultar_mantenciones',
  description: 'Busca contratos de mantención por cliente o estado.',
  parameters: filtros(ESTADOS_COTIZACION),
  kind: 'read',
  execute: cotizaciones('mantenciones', "= 'maintenance'"),
}

export const consultarFacturasTool: AgentTool = {
  name: 'consultar_facturas',
  description: 'Busca facturas por cliente o estado de pago, con saldo y vencimiento.',
  parameters: filtros('Estado de pago, por ejemplo pagada.'),
  kind: 'read',
  execute: (args, ctx) =>
    listar(ctx, args, {
      nombre: 'facturas',
      select: `i.id, q.correlative AS cotizacion, c.name AS cliente, i.status AS estado,
        i.date AS fecha, i.total_amount, b.balance, b.payment_state, b.days_overdue`,
      where: `FROM invoices i
        LEFT JOIN v_invoice_balance b ON b.invoice_id = i.id
        LEFT JOIN quotations q ON q.id = i.quotation_id
        LEFT JOIN clients c ON c.id = i.client_id
        WHERE i.deleted_at IS NULL`,
      estado: 'b.payment_state',
      order: 'i.date DESC',
    }),
}

export const consultarProyectosTool: AgentTool = {
  name: 'consultar_proyectos',
  description: 'Busca obras por cliente o estado, con avance, presupuesto y gasto.',
  parameters: filtros('planning, in_progress, completed, paused o cancelled.'),
  kind: 'read',
  execute: (args, ctx) =>
    listar(ctx, args, {
      nombre: 'proyectos',
      select: `p.id, p.name AS nombre, c.name AS cliente, p.status AS estado,
        p.progress_pct AS avance, p.budget AS presupuesto, p.end_date AS termino,
        sp.gasto_real`,
      where: `FROM projects p
        LEFT JOIN v_project_spending sp ON sp.project_id = p.id
        LEFT JOIN clients c ON c.id = p.client_id
        WHERE p.deleted_at IS NULL`,
      estado: 'p.status',
      order: 'p.created_at DESC',
    }),
}

export const consultarKpisTool: AgentTool = {
  name: 'consultar_kpis',
  description:
    'Indicadores del negocio. Vistas: kpis, cartera, antiguedad (de la deuda), margen, clientes.',
  parameters: {
    type: 'object',
    properties: {
      vista: { type: 'string', enum: ['kpis', 'cartera', 'antiguedad', 'margen', 'clientes'] },
    },
  },
  kind: 'read',
  execute: async (args, ctx) => {
    const vista = String(args.vista || 'kpis') as keyof typeof dashboardQueries
    const consulta = dashboardQueries[vista]
    if (!consulta) throw httpError(`Vista desconocida: ${vista}`, 422)
    return {
      output: limpiar(await consulta(ctx.pool)) as Record<string, unknown>,
      summary: `Consultó indicadores (${vista})`,
    }
  },
}
