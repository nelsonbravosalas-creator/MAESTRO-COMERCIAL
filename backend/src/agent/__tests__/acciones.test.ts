import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { AgentContext } from '../types'

const api = vi.hoisted(() => ({
  fullQuotation: vi.fn(),
  applyQuotationUpdate: vi.fn(),
  applyQuotationDuplicate: vi.fn(),
  applyQuotationStatus: vi.fn(),
  applyInvoiceStatus: vi.fn(),
  applyProjectUpdate: vi.fn(),
}))
vi.mock('../../api/quotations', () => ({
  LOCKED_STATUSES: ['Adjudicada', 'Perdida', 'Anulada', 'Cerrada'],
  fullQuotation: api.fullQuotation,
  applyQuotationUpdate: api.applyQuotationUpdate,
  applyQuotationDuplicate: api.applyQuotationDuplicate,
  applyQuotationStatus: api.applyQuotationStatus,
}))
vi.mock('../../api/invoices', () => ({ applyInvoiceStatus: api.applyInvoiceStatus }))
vi.mock('../../api/projects', () => ({ applyProjectUpdate: api.applyProjectUpdate }))

import { editarLineasTool, versionarCotizacionTool } from '../tools/lineasTool'
import { cambiarEstadoCotizacionTool, cambiarEstadoFacturaTool } from '../tools/estadoTool'
import { actualizarProyectoTool } from '../tools/modulosTool'
import { abrirPantallaTool, generarPdfTool } from '../tools/pantallaTool'
import {
  buscarCotizacionesTool,
  consultarFacturasTool,
  consultarProyectosTool,
} from '../tools/consultasTool'
import { ToolRegistry } from '../registry'

const Q = {
  id: 'q1',
  correlative: 'SYM-1-12-2026',
  status: 'Borrador',
  kind: 'project',
  version: 3,
  client_id: 'c1',
  date: '2026-12-01',
  categories: [{ category_id: 'mat' }],
  terms: [{ term_type: 'scope', content: 'x' }],
  line_items: [
    { id: 'l1', category_id: 'mat', description: 'Filtro', quantity: 2, days: 1, unit_price: 100 },
    { id: 'l2', category_id: 'log', description: 'Viático', quantity: 1, days: 2, unit_price: 50 },
  ],
}
const query = vi.fn()
const ctx = (over: Partial<AgentContext> = {}) =>
  ({
    pool: { query },
    userId: 'u1',
    userRole: 'admin',
    quotationId: 'q1',
    ...over,
  }) as unknown as AgentContext

beforeEach(() => {
  Object.values(api).forEach(f => f.mockReset())
  query.mockReset()
  query.mockResolvedValue({ rows: [] })
  api.fullQuotation.mockResolvedValue(Q)
})

describe('editar líneas', () => {
  it('quita y cambia solo lo pedido, conservando categorías, términos y versión', async () => {
    api.applyQuotationUpdate.mockResolvedValue(Q)
    const args = await editarLineasTool.prepare!(
      { quitar: ['l2'], cambiar: [{ linea_id: 'l1', cantidad: 5 }] },
      ctx()
    )
    await editarLineasTool.execute(args, ctx())
    const body = api.applyQuotationUpdate.mock.calls[0][2]
    expect(body.line_items).toHaveLength(1)
    expect(body.line_items[0]).toMatchObject({ quantity: 5, unit_price: 100 })
    expect(body).toMatchObject({ version: 3, categories: Q.categories, terms: Q.terms })
    expect(editarLineasTool.describe!(args)).toContain('Viático')
  })

  it('una línea inexistente o una cotización bloqueada falla al proponer', async () => {
    await expect(editarLineasTool.prepare!({ quitar: ['zz'] }, ctx())).rejects.toMatchObject({
      status: 422,
    })
    api.fullQuotation.mockResolvedValue({ ...Q, status: 'Adjudicada' })
    await expect(
      editarLineasTool.prepare!({ quitar: ['l1'] }, ctx({ userRole: 'commercial' }))
    ).rejects.toMatchObject({ status: 403 })
  })

  it('versionar usa el siguiente -Vn y exige motivo', async () => {
    query.mockResolvedValue({
      rows: [{ correlative: 'SYM-1-12-2026' }, { correlative: 'SYM-1-12-2026-V2' }],
    })
    api.applyQuotationDuplicate.mockResolvedValue({ ...Q, id: 'q2' })
    await expect(versionarCotizacionTool.prepare!({}, ctx())).rejects.toMatchObject({
      status: 422,
    })
    const args = await versionarCotizacionTool.prepare!({ motivo: 'cambio de alcance' }, ctx())
    await versionarCotizacionTool.execute(args, ctx())
    expect(api.applyQuotationDuplicate.mock.calls[0][2]).toEqual({
      correlative: 'SYM-1-12-2026-V3',
      version_reason: 'cambio de alcance',
    })
  })
})

describe('estados', () => {
  it('solo admin y manager ven las herramientas de estado', () => {
    const r = new ToolRegistry()
    const nombres = r.getToolsForRole('commercial').map(t => t.name)
    expect(nombres).not.toContain('cambiar_estado_cotizacion')
    expect(nombres).not.toContain('cambiar_estado_factura')
    expect(r.getToolsForRole('manager').map(t => t.name)).toContain('cambiar_estado_factura')
  })

  it('un estado inválido falla al proponer', async () => {
    await expect(
      cambiarEstadoCotizacionTool.prepare!({ status: 'Inventado' }, ctx())
    ).rejects.toMatchObject({ status: 422 })
    await expect(
      cambiarEstadoFacturaTool.prepare!({ invoice_id: 'i1', status: 'x' }, ctx())
    ).rejects.toMatchObject({ status: 422 })
  })

  it('la propuesta de factura muestra su número, no el identificador', async () => {
    query.mockResolvedValue({ rows: [{ id: 'i1', number: 'F-123' }] })
    const args = await cambiarEstadoFacturaTool.prepare!(
      { invoice_id: 'i1', status: 'paid' },
      ctx()
    )
    expect(cambiarEstadoFacturaTool.describe!(args)).toContain('F-123')
  })

  it('aplica el estado con la misma función que la ruta', async () => {
    api.applyQuotationStatus.mockResolvedValue({ id: 'q1', status: 'Enviada' })
    const args = await cambiarEstadoCotizacionTool.prepare!({ status: 'Enviada' }, ctx())
    const r = await cambiarEstadoCotizacionTool.execute(args, ctx())
    expect(api.applyQuotationStatus).toHaveBeenCalledWith(expect.anything(), 'q1', {
      status: 'Enviada',
      oper_state: undefined,
    })
    expect(r.mutatedQuotation).toBeDefined()
  })
})

describe('consultas y proyectos', () => {
  it('las salidas no llevan RUT ni correo y avisan lo omitido', async () => {
    query.mockResolvedValue({
      rows: [{ id: 'q1', correlativo: 'A', cliente: 'Ana ana@x.cl 76.123.456-7', total: 25 }],
    })
    for (const tool of [buscarCotizacionesTool, consultarFacturasTool, consultarProyectosTool]) {
      const r = await tool.execute({}, ctx())
      const texto = JSON.stringify(r.output)
      expect(texto).not.toContain('ana@x.cl')
      expect(texto).not.toContain('76.123.456-7')
      expect(r.output.omitidas).toBe(24)
      expect(query.mock.calls[query.mock.calls.length - 1][0]).toContain('LIMIT 20')
    }
  })

  it('actualizar solo el avance no envía estado; fuera de rango falla', async () => {
    query.mockResolvedValue({ rows: [{ id: 'p1', name: 'Obra' }] })
    api.applyProjectUpdate.mockResolvedValue({ id: 'p1' })
    const args = await actualizarProyectoTool.prepare!(
      { project_id: 'p1', progress_pct: 40 },
      ctx()
    )
    await actualizarProyectoTool.execute(args, ctx())
    expect(api.applyProjectUpdate).toHaveBeenCalledWith(expect.anything(), 'p1', {
      status: undefined,
      progress_pct: 40,
    })
    await expect(
      actualizarProyectoTool.prepare!({ project_id: 'p1', progress_pct: 140 }, ctx())
    ).rejects.toMatchObject({ status: 422 })
  })
})

describe('acciones de pantalla', () => {
  it('abre la mantención en su pantalla y deja la cotización activa', async () => {
    query.mockResolvedValue({ rows: [{ id: 'm1', correlative: 'MTC-1', kind: 'maintenance' }] })
    const r = await abrirPantallaTool.execute({ pagina: 'quotations', correlativo: 'MTC-1' }, ctx())
    expect(r.uiAction).toEqual({ type: 'abrir', page: 'maintenance', id: 'm1' })
  })

  it('un correlativo inexistente no genera acción', async () => {
    await expect(generarPdfTool.execute({ correlativo: 'NO' }, ctx())).rejects.toMatchObject({
      status: 404,
    })
  })

  it('navega a una pantalla sin registro', async () => {
    const r = await abrirPantallaTool.execute({ pagina: 'invoices' }, ctx({ quotationId: null }))
    expect(r.uiAction).toEqual({ type: 'abrir', page: 'invoices' })
  })
})

describe('el bucle entrega las acciones de pantalla', () => {
  it('devuelve ui_actions al navegador', async () => {
    const llm = await import('../../services/llm')
    const usage = { tokensIn: 1, tokensOut: 1 }
    vi.spyOn(llm, 'callLlmWithTools')
      .mockResolvedValueOnce({
        text: '',
        functionCalls: [{ name: 'abrir_pantalla', args: { pagina: 'invoices' } }],
        modelContent: { role: 'model', parts: [{ text: '' }] },
        usage,
      })
      .mockResolvedValueOnce({
        text: 'Listo',
        functionCalls: [],
        modelContent: { role: 'model', parts: [{ text: 'Listo' }] },
        usage,
      })
    const { runAgentLoop } = await import('../loop')
    query.mockResolvedValue({ rows: [{ id: 'r1' }] })
    const r = await runAgentLoop(
      ctx({ instruction: 'abre facturas', recentTurns: [], graphContext: '', model: 'm' })
    )
    expect(r.ui_actions).toEqual([{ type: 'abrir', page: 'invoices' }])
  })
})
