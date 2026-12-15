import { describe, it, expect, vi, beforeEach } from 'vitest'

const apiMock = vi.hoisted(() => ({
  getCatalog: vi.fn(),
  getElectricalCatalog: vi.fn(),
  getClients: vi.fn(),
  getQuotations: vi.fn(),
  getQuotation: vi.fn(),
  getConfig: vi.fn(),
}))
vi.mock('../../api/api', () => ({
  default: apiMock,
  api: apiMock,
  ApiError: class extends Error {},
}))

import { useUiActions, openUiAction, receiveUiActions, settleUiActions } from '../uiActionsStore'
import { useMaestro } from '../maestro-store'
import { useUiStore } from '../uiStore'

const q = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    correlative: id,
    kind: 'project',
    version: 1,
    items: { mat: [{ id: 'x' }] },
    scope: [],
    exclusions: [],
    commercial: [],
    ...extra,
  }) as never

beforeEach(() => {
  apiMock.getCatalog.mockResolvedValue({})
  apiMock.getElectricalCatalog.mockResolvedValue([])
  apiMock.getClients.mockResolvedValue([])
  apiMock.getConfig.mockResolvedValue({})
  apiMock.getQuotations.mockResolvedValue([q('a'), q('b', { kind: 'maintenance' })])
  useMaestro.setState({ quotations: [q('a')], activeId: 'a', unsaved: false })
  useUiActions.setState({ queue: [], intent: null })
  useUiStore.setState({ toasts: [], confirmRequest: null })
})

describe('abrir lo que pidió el asistente', () => {
  it('abre la mantención en su pantalla y la deja activa', async () => {
    const page = await openUiAction({ type: 'abrir', page: 'maintenance', id: 'b' })
    expect(page).toBe('maintenance')
    expect(useMaestro.getState().activeId).toBe('b')
    expect(useUiActions.getState().intent).toEqual({ id: 'b', pdf: false })
  })

  it('el PDF abre la pantalla que corresponde y pide el documento', async () => {
    expect(await openUiAction({ type: 'pdf', quotationId: 'b' })).toBe('maintenance')
    expect(useUiActions.getState().intent).toEqual({ id: 'b', pdf: true })
  })

  it('con cambios sin guardar pregunta antes de cambiar de cotización', async () => {
    useMaestro.setState({ unsaved: true })
    const pending = openUiAction({ type: 'abrir', page: 'maintenance', id: 'b' })
    await vi.waitFor(() => expect(useUiStore.getState().confirmRequest).not.toBeNull())
    useUiStore.getState().confirmRequest!.resolve(false)
    expect(await pending).toBeNull()
    expect(useMaestro.getState().activeId).toBe('a')
  })
})

describe('actualizar tras una acción del asistente', () => {
  it('no pisa la cotización con cambios sin guardar y avisa', async () => {
    useMaestro.setState({ unsaved: true })
    apiMock.getQuotations.mockResolvedValue([q('a', { version: 2, items: {} })])
    await useMaestro.getState().refreshAfterAgent()
    const active = useMaestro.getState().quotations.find(x => x.id === 'a')!
    expect(active.version).toBe(1)
    expect(useMaestro.getState().unsaved).toBe(true)
    expect(useUiStore.getState().toasts[0].message).toContain('Hay cambios sin guardar')
  })

  it('sin cambios locales trae la versión del servidor', async () => {
    apiMock.getQuotations.mockResolvedValue([q('a', { version: 2 })])
    apiMock.getQuotation.mockResolvedValue(q('a', { version: 2 }))
    await useMaestro.getState().refreshAfterAgent()
    expect(useMaestro.getState().quotations.find(x => x.id === 'a')!.version).toBe(2)
  })
})

describe('acciones de pantalla con cambios por confirmar', () => {
  const pdf = { type: 'pdf', quotationId: 'a' } as const
  const pend = (id: string) => ({ id, tool: 't', summary: 's', expires_at: '' })

  it('esperan a que se confirmen todos los cambios', () => {
    receiveUiActions([pdf], [pend('p1'), pend('p2')])
    expect(useUiActions.getState().queue).toEqual([])
    settleUiActions('p1', true)
    expect(useUiActions.getState().queue).toEqual([])
    settleUiActions('p2', true)
    expect(useUiActions.getState().queue).toEqual([pdf])
  })

  it('se descartan si se cancela un cambio', () => {
    receiveUiActions([pdf], [pend('p3')])
    settleUiActions('p3', false)
    expect(useUiActions.getState().queue).toEqual([])
  })

  it('sin cambios pendientes corren de inmediato', () => {
    receiveUiActions([pdf])
    expect(useUiActions.getState().queue).toEqual([pdf])
  })
})

describe('refresco sin perder lo escrito durante la carga', () => {
  it('conserva lo editado mientras llegaba la respuesta', async () => {
    useMaestro.setState({ unsaved: true })
    apiMock.getQuotations.mockImplementation(async () => {
      useMaestro.setState({ quotations: [q('a', { ref: 'recién escrito' })] })
      return [q('a', { version: 2, items: {} })]
    })
    await useMaestro.getState().refreshAfterAgent()
    expect(useMaestro.getState().quotations.find(x => x.id === 'a')!.ref).toBe('recién escrito')
  })
})
