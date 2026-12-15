import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { CategoryId, CostCategory, CostItem, MasterQuotation } from '../../types'

// vi.mock() se hoistea al tope del archivo, así que cualquier variable que
// use la factory debe declararse con vi.hoisted() para no romper por orden.
const { MockApiError } = vi.hoisted(() => {
  class MockApiError extends Error {
    status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  }
  return { MockApiError }
})

vi.mock('../../api/api', () => ({
  ApiError: MockApiError,
  default: {
    createQuotation: vi.fn(),
    updateQuotation: vi.fn(),
    duplicateQuotation: vi.fn(),
    getQuotations: vi.fn().mockResolvedValue([]),
    getQuotation: vi.fn(),
    getCatalog: vi.fn().mockResolvedValue({}),
    getElectricalCatalog: vi.fn().mockResolvedValue([]),
    getClients: vi.fn().mockResolvedValue([]),
    getConfig: vi.fn().mockResolvedValue({ uf_value: '39500', iva_pct: '19', dolar_value: '950' }),
    createCatalogItem: vi.fn(),
    updateCatalogItem: vi.fn(),
    createElectricalItem: vi.fn(),
    updateElectricalItem: vi.fn(),
  },
}))

import api, { ApiError } from '../../api/api'
import {
  CatalogSaveError,
  calcCat,
  calcTotals,
  generateCorrelative,
  generateVersionCorrelative,
  useMaestro,
} from '../maestro-store'

function makeCategory(overrides: Partial<CostCategory> = {}): CostCategory {
  return {
    id: 'mo',
    label: 'Mano de Obra',
    margin: 20,
    color: '#000',
    showDetails: false,
    showValues: false,
    note: '',
    collapsed: false,
    ...overrides,
  }
}

function makeItem(overrides: Partial<CostItem> = {}): CostItem {
  return { id: 'i1', desc: 'Item', unidad: 'Und', cant: 2, unit: 100, days: 1, ...overrides }
}

function emptyItems(): Record<CategoryId, CostItem[]> {
  return { mo: [], log: [], mat: [], rep: [], ins: [], mec: [], ele: [], cu: [] }
}

function makeQuotation(overrides: Partial<MasterQuotation> = {}): MasterQuotation {
  const base: MasterQuotation = {
    id: 'srv-1',
    correlative: 'SYM-001-01-2026',
    client_id: 'c1',
    client_name: 'Cliente',
    contact_id: null,
    contact: '',
    enduser: '',
    ref: '',
    date: '2026-01-01',
    valid_until: null,
    status: 'Borrador',
    operState: null,
    uf: 39000,
    iva: 19,
    notes: null,
    version: 1,
    categories: [makeCategory()],
    items: { ...emptyItems(), mo: [makeItem()] },
    scope: [],
    exclusions: [],
    commercial: [],
    total: 0,
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    kind: 'project',
    equipment_count: null,
    equipment_description: null,
    frequency: null,
    visits_per_year: null,
    contract_start_date: null,
    usd: 950,
    show_uf_equivalent: false,
    show_usd_equivalent: false,
    display_currency: 'CLP',
    mtc_config: null,
    mtc_active_system: 0,
    invoice_count: 0,
    invoice_count_max: 1,
    total_con_iva: 0,
    invoiced_total: 0,
    oc_number: null,
    oc_date: null,
    oc_conditions: null,
    oc_document_name: null,
    oc_document_size: null,
    loss_reason: null,
    loss_competitor: null,
    loss_notes: null,
    follow_up_date: null,
    sent_at: null,
    awarded_at: null,
    closed_at: null,
    version_reason: null,
    parent_version_id: null,
    approved_by: null,
    approved_at: null,
    approval_notes: null,
  }
  return { ...base, ...overrides }
}

describe('calcCat / calcTotals', () => {
  it('calcula costo, venta y beneficio con margen normal', () => {
    const categories = [makeCategory({ margin: 20 })]
    const items = { ...emptyItems(), mo: [makeItem({ cant: 2, unit: 100, days: 1 })] }
    const r = calcCat('mo', categories, items)
    expect(r.costo).toBe(200)
    expect(r.venta).toBeCloseTo(250)
    expect(r.beneficio).toBeCloseTo(50)
  })

  it('clampea el margen a un máximo de 99.9% para evitar división por cero', () => {
    const categories = [makeCategory({ margin: 150 })]
    const items = { ...emptyItems(), mo: [makeItem({ cant: 1, unit: 100, days: 1 })] }
    const r = calcCat('mo', categories, items)
    expect(r.margin).toBe(99.9)
    expect(r.venta).toBeCloseTo(100 / (1 - 0.999))
  })

  it('calcTotals suma costo/venta/beneficio de todas las categorías', () => {
    const q = makeQuotation({
      categories: [makeCategory({ id: 'mo', margin: 20 }), makeCategory({ id: 'log', margin: 0 })],
      items: {
        ...emptyItems(),
        mo: [makeItem({ cant: 2, unit: 100, days: 1 })],
        log: [makeItem({ id: 'i2', cant: 1, unit: 50, days: 1 })],
      },
    })
    const totals = calcTotals(q)
    expect(totals.costo).toBeCloseTo(250)
  })
})

describe('generateCorrelative', () => {
  it('empieza en 001 cuando no hay cotizaciones previas', () => {
    expect(generateCorrelative([])).toMatch(/^SYM-001-\d{2}-\d{4}$/)
  })

  it('continúa desde el correlativo más alto del año en curso', () => {
    const yyyy = new Date().getFullYear()
    const existing = [
      makeQuotation({ correlative: `SYM-005-01-${yyyy}` }),
      makeQuotation({ correlative: `SYM-002-01-${yyyy}` }),
    ]
    expect(generateCorrelative(existing)).toMatch(new RegExp(`^SYM-006-\\d{2}-${yyyy}$`))
  })

  it('reinicia la numeración en un año nuevo: ignora correlativos de otros años', () => {
    const yyyy = new Date().getFullYear()
    const existing = [
      makeQuotation({ correlative: `SYM-028-11-${yyyy - 1}` }),
      makeQuotation({ correlative: `SYM-030-11-${yyyy - 1}-V2` }),
    ]
    expect(generateCorrelative(existing)).toMatch(new RegExp(`^SYM-001-\\d{2}-${yyyy}$`))
  })
})

describe('generateVersionCorrelative — botón "Nueva versión"', () => {
  it('agrega -V1 la primera vez, manteniendo el mismo N° base', () => {
    const existing = [makeQuotation({ correlative: 'SYM-003-07-2026' })]
    expect(generateVersionCorrelative(existing, 'SYM-003-07-2026')).toBe('SYM-003-07-2026-V1')
  })

  it('sigue la secuencia V2, V3... a partir de la versión más alta ya creada', () => {
    const existing = [
      makeQuotation({ correlative: 'SYM-003-07-2026' }),
      makeQuotation({ correlative: 'SYM-003-07-2026-V1' }),
    ]
    expect(generateVersionCorrelative(existing, 'SYM-003-07-2026-V1')).toBe('SYM-003-07-2026-V2')
  })

  it('no se confunde con correlativos de otro N° base', () => {
    const existing = [
      makeQuotation({ correlative: 'SYM-003-07-2026-V1' }),
      makeQuotation({ correlative: 'SYM-009-07-2026-V5' }),
    ]
    expect(generateVersionCorrelative(existing, 'SYM-003-07-2026-V1')).toBe('SYM-003-07-2026-V2')
  })
})

// Regression test: saveActive() solía marcar `unsaved: false` de inmediato y
// tragarse cualquier error de red, haciendo que los botones de sync mintieran
// sobre si el guardado realmente llegó al backend. Ver maestro-store.ts.
describe('saveActive — no debe marcar "unsaved:false" si el backend rechaza el guardado', () => {
  beforeEach(() => {
    ;(api.createQuotation as any).mockReset()
    ;(api.updateQuotation as any).mockReset()
  })

  it('cotización existente: si updateQuotation falla, unsaved sigue en true y el error se propaga', async () => {
    ;(api.updateQuotation as any).mockRejectedValue(new Error('Network down'))
    const q = makeQuotation({ id: 'srv-1' })
    useMaestro.setState({ quotations: [q], activeId: 'srv-1', unsaved: true })

    await expect(useMaestro.getState().saveActive()).rejects.toThrow('Network down')
    expect(useMaestro.getState().unsaved).toBe(true)
  })

  it('cotización existente: si updateQuotation resuelve, unsaved pasa a false', async () => {
    const q = makeQuotation({ id: 'srv-1' })
    ;(api.updateQuotation as any).mockResolvedValue({ ...q, version: 2 })
    useMaestro.setState({ quotations: [q], activeId: 'srv-1', unsaved: true })

    await useMaestro.getState().saveActive()
    expect(useMaestro.getState().unsaved).toBe(false)
  })

  it('borrador local: si createQuotation falla con un error genérico, unsaved sigue en true', async () => {
    ;(api.createQuotation as any).mockRejectedValue(new Error('Network down'))
    const q = makeQuotation({ id: 'q-123' })
    useMaestro.setState({ quotations: [q], activeId: 'q-123', unsaved: true })

    await expect(useMaestro.getState().saveActive()).rejects.toThrow('Network down')
    expect(useMaestro.getState().unsaved).toBe(true)
  })

  it('rechaza sin llamar al backend si la cotización no tiene client_id', async () => {
    const q = makeQuotation({ id: 'q-999', client_id: '' })
    useMaestro.setState({ quotations: [q], activeId: 'q-999', unsaved: true })

    await expect(useMaestro.getState().saveActive()).rejects.toThrow(/cliente/i)
    expect(api.createQuotation).not.toHaveBeenCalled()
    expect(useMaestro.getState().unsaved).toBe(true)
  })

  it('borrador local: reintenta con un correlativo fresco si el backend devuelve 409 por correlativo duplicado', async () => {
    const q = makeQuotation({ id: 'q-321', correlative: 'SYM-001-01-2026' })
    ;(api.createQuotation as any)
      .mockRejectedValueOnce(new ApiError(409, 'Quotation correlative already exists'))
      .mockResolvedValueOnce({ ...q, id: 'srv-321', correlative: 'SYM-002-01-2026', version: 1 })
    ;(api.getQuotations as any).mockResolvedValueOnce([
      makeQuotation({ id: 'srv-1', correlative: 'SYM-001-01-2026' }),
    ])
    useMaestro.setState({ quotations: [q], activeId: 'q-321', unsaved: true })

    await useMaestro.getState().saveActive()

    expect(api.createQuotation).toHaveBeenCalledTimes(2)
    expect(useMaestro.getState().unsaved).toBe(false)
    expect(useMaestro.getState().activeId).toBe('srv-321')
  })

  it('no pisa activeId/unsaved si el usuario ya pasó a otra cotización antes de que termine el guardado', async () => {
    const x = makeQuotation({ id: 'q-1', correlative: 'SYM-001-01-2026' })
    const y = makeQuotation({ id: 'srv-2', correlative: 'SYM-002-01-2026' })
    let resolveSave!: (v: MasterQuotation) => void
    ;(api.createQuotation as any).mockReturnValue(
      new Promise(res => {
        resolveSave = res
      })
    )
    useMaestro.setState({ quotations: [x, y], activeId: 'q-1', unsaved: true })

    const savePromise = useMaestro.getState().saveActive()
    // El usuario navega a "y" antes de que el guardado de "x" responda
    useMaestro.setState({ activeId: 'srv-2', unsaved: true })

    resolveSave({ ...x, id: 'srv-1', version: 1 })
    await savePromise

    expect(useMaestro.getState().activeId).toBe('srv-2')
    expect(useMaestro.getState().unsaved).toBe(true)
  })
})

// Regression test: reportado como "edito la cotización en el teléfono pero el
// PC sigue sin ver los valores". GET /api/quotations es liviano (sin items ni
// terms) — loadData() mergea preservando lo que ya está cacheado localmente.
// El bug: el merge decidía si preservar por "¿tengo items en caché?", sin
// mirar si esos items eran de una versión vieja. Un dispositivo que abrió la
// cotización antes de que otro la editara quedaba con esa foto vieja para
// siempre, porque el merge nunca la consideraba obsoleta.
describe('loadData — no debe preservar items locales obsoletos', () => {
  beforeEach(() => {
    ;(api.getQuotations as any).mockReset()
  })

  it('descarta los items locales si el servidor tiene una versión más nueva', async () => {
    const staleLocal = makeQuotation({
      id: 'srv-1',
      version: 1,
      items: { ...emptyItems(), mo: [makeItem({ desc: 'Versión vieja (PC)' })] },
    })
    const serverLightweight = makeQuotation({
      id: 'srv-1',
      version: 2, // editada en otro dispositivo desde que este cacheó la v1
      items: emptyItems(), // GET /api/quotations no trae items
    })
    ;(api.getQuotations as any).mockResolvedValue([serverLightweight])
    useMaestro.setState({ quotations: [staleLocal] })

    await useMaestro.getState().loadData()

    const result = useMaestro.getState().quotations.find(q => q.id === 'srv-1')
    expect(result?.version).toBe(2)
    expect(result?.items.mo).toEqual([]) // no debe arrastrar el item viejo
  })

  it('preserva los items locales si son de la misma versión que el servidor (edición en curso)', async () => {
    const localWithItems = makeQuotation({
      id: 'srv-1',
      version: 1,
      items: { ...emptyItems(), mo: [makeItem({ desc: 'Edición local sin guardar' })] },
    })
    const serverLightweight = makeQuotation({ id: 'srv-1', version: 1, items: emptyItems() })
    ;(api.getQuotations as any).mockResolvedValue([serverLightweight])
    useMaestro.setState({ quotations: [localWithItems] })

    await useMaestro.getState().loadData()

    const result = useMaestro.getState().quotations.find(q => q.id === 'srv-1')
    expect(result?.items.mo[0]?.desc).toBe('Edición local sin guardar')
  })
})

describe('loadData — doc_style local vs servidor', () => {
  beforeEach(() => {
    ;(api.getQuotations as any).mockReset()
  })
  const withItems = () => ({ ...emptyItems(), mo: [makeItem({ desc: 'x' })] })

  it('un Estándar (null) elegido y sin guardar no revierte al estilo del servidor', async () => {
    const local = makeQuotation({ id: 'srv-1', version: 1, items: withItems() })
    ;(local as any).doc_style = null
    const server = makeQuotation({ id: 'srv-1', version: 1, items: emptyItems() })
    ;(server as any).doc_style = 'agrupado'
    ;(api.getQuotations as any).mockResolvedValue([server])
    useMaestro.setState({ quotations: [local] })
    await useMaestro.getState().loadData()
    expect(useMaestro.getState().quotations.find(q => q.id === 'srv-1')?.doc_style).toBeNull()
  })

  it('si el local no cargó doc_style (undefined) usa el del servidor', async () => {
    const local = makeQuotation({ id: 'srv-1', version: 1, items: withItems() })
    delete (local as any).doc_style
    const server = makeQuotation({ id: 'srv-1', version: 1, items: emptyItems() })
    ;(server as any).doc_style = 'agrupado'
    ;(api.getQuotations as any).mockResolvedValue([server])
    useMaestro.setState({ quotations: [local] })
    await useMaestro.getState().loadData()
    expect(useMaestro.getState().quotations.find(q => q.id === 'srv-1')?.doc_style).toBe('agrupado')
  })
})

describe('saveCatalogs — el error dice qué fila falló (F6)', () => {
  const vacio = () => ({ mo: [], log: [], mat: [], rep: [], ins: [], mec: [], ele: [], cu: [] })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('una fila sin descripción se reporta con su categoría e índice, sin llamar a la API', async () => {
    useMaestro.setState({
      catalogs: {
        ...vacio(),
        mo: [
          { id: 'a', desc: 'Supervisor', unidad: 'Hora', price: 120000 },
          { id: 'tmp-1', desc: '  ', unidad: 'Und', price: 0 },
        ],
      },
    })
    const err = await useMaestro
      .getState()
      .saveCatalogs()
      .catch(e => e)
    expect(err).toBeInstanceOf(CatalogSaveError)
    expect(err).toMatchObject({ catId: 'mo', idx: 1 })
    expect(api.createCatalogItem).not.toHaveBeenCalled()
    expect(api.updateCatalogItem).not.toHaveBeenCalled()
  })

  it('si el backend rechaza un ítem (409 duplicado), el error trae su categoría, índice y motivo', async () => {
    vi.mocked(api.createElectricalItem).mockRejectedValueOnce(
      new Error('Ya existe el ítem "cable" en Materiales Eléctricos')
    )
    useMaestro.setState({
      catalogs: { ...vacio(), ele: [{ id: 'tmp-9', desc: 'cable', unidad: 'Mt', price: 850 }] },
    })
    const err = await useMaestro
      .getState()
      .saveCatalogs()
      .catch(e => e)
    expect(err).toBeInstanceOf(CatalogSaveError)
    expect(err).toMatchObject({ catId: 'ele', idx: 0 })
    expect(err.message).toContain('Ya existe el ítem')
  })
})
