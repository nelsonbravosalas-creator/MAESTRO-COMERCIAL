import type {
  PerfilInputs,
  PerfilGuardado,
  RecalculoItem,
  RemuneracionParametros,
  RemuneracionParametrosResponse,
  RemuneracionResultado,
} from '../types/remuneraciones'
// ============================================================
// MAESTRO COMERCIAL — API Client v2.0
// Mapea backend ↔ tipos UI del store
// ============================================================
import type {
  CatalogItemUI,
  CatalogsUI,
  CategoryId,
  MasterClient,
  MasterContact,
  ClientContact,
  MasterQuotation,
  CostCategory,
  CostItem,
  InvoiceMilestone,
  QuotationActivity,
  AgingTramo,
  CarteraData,
  CycleTimes,
  MarginAnalysisRow,
  ExecutionCost,
  User,
  LoginResponse,
  QuoteStatus,
  OperState,
  QuotationKind,
  MtcConfig,
  MtcFrequency,
  TermType,
} from '../types'

// ── Base URL ──────────────────────────────────────────────────
const BASE = import.meta.env.VITE_API_URL ?? ''

// ── Token helpers ─────────────────────────────────────────────
const getToken = () => localStorage.getItem('authToken') ?? ''
const clearAuth = () => {
  localStorage.removeItem('authToken')
  localStorage.removeItem('refreshToken')
  localStorage.removeItem('user')
}

// ── Errores ───────────────────────────────────────────────────
// Lleva el status HTTP para que el caller distinga p.ej. un 409
// (conflicto de versión) de un error genérico de red/servidor.
export class ApiError extends Error {
  status: number
  data?: unknown
  constructor(status: number, message: string, data?: unknown) {
    super(message)
    this.status = status
    this.data = data
  }
}

// ── Fetch base ────────────────────────────────────────────────
async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getToken()}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  if (res.status === 401) {
    // Intentar refresh antes de desloguear
    const refreshed = await tryRefresh()
    if (refreshed) return req<T>(method, path, body)
    clearAuth()
    // Sobrevive al reload para que Login.tsx explique por qué volvió a pedir
    // credenciales, en vez de aparecer como si la sesión nunca hubiese existido.
    sessionStorage.setItem('sessionExpiredMsg', '1')
    window.location.reload()
    throw new ApiError(401, 'Session expired')
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new ApiError(res.status, err.message ?? err.error ?? `HTTP ${res.status}`, err)
  }

  return res.json() as Promise<T>
}

// Las peticiones en paralelo (p.ej. loadData() con Promise.all) pueden recibir
// 401 casi al mismo tiempo cuando el access token expira. Si cada una llamara
// a /api/auth/refresh por su cuenta, todas mandarían el MISMO refresh token
// viejo; el backend rota ese token en la primera llamada y trata a las demás
// como reuso de un token ya rotado, revocando todas las sesiones del usuario
// (ver backend/src/api/auth.ts, detección de reuso). Compartir esta promesa
// entre llamadas concurrentes asegura que solo se dispare un refresh real.
let refreshPromise: Promise<boolean> | null = null

async function tryRefresh(): Promise<boolean> {
  if (refreshPromise) return refreshPromise
  refreshPromise = doRefresh().finally(() => {
    refreshPromise = null
  })
  return refreshPromise
}

async function doRefresh(): Promise<boolean> {
  const rt = localStorage.getItem('refreshToken')
  if (!rt) return false
  try {
    const res = await fetch(`${BASE}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: rt }),
    })
    if (!res.ok) return false
    const data = await res.json()
    localStorage.setItem('authToken', data.token)
    // Actualizar refresh token si el backend rota tokens
    if (data.refresh_token) localStorage.setItem('refreshToken', data.refresh_token)
    return true
  } catch {
    return false
  }
}

const get = <T>(path: string) => req<T>('GET', path)
const post = <T>(path: string, body: unknown) => req<T>('POST', path, body)
const put = <T>(path: string, body: unknown) => req<T>('PUT', path, body)
const patch = <T>(path: string, body: unknown) => req<T>('PATCH', path, body)
const del = <T>(path: string) => req<T>('DELETE', path)

interface CursorPage<T> {
  data: T[]
  next_cursor: string | null
  has_more: boolean
}

// A-11: el backend pagina por cursor (máx. 200 filas por página) en vez de
// devolver la tabla completa en una sola consulta. La UI actual sigue
// trabajando con la lista completa en memoria (ordena/filtra en el cliente),
// así que acá se recorren las páginas y se concatenan — sin eso, una cuenta
// con más de 200 cotizaciones dejaría de ver el resto en silencio.
// Tope de seguridad en 20 páginas (4000 filas): más que eso, lo que hace
// falta es una UI con paginación real, no seguir subiendo este número.
async function getAllPages<T>(basePath: string, limit = 200): Promise<T[]> {
  const items: T[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })
    const res = await get<CursorPage<T>>(`${basePath}?${qs.toString()}`)
    items.push(...res.data)
    if (!res.has_more || !res.next_cursor) break
    cursor = res.next_cursor
  }
  return items
}

// ── Contratos canónicos del backend (Raw DTOs) ───────────────

export interface RawCatalogItem {
  id: string
  category_id?: string
  description: string
  unit_name: string
  unit_price: number | string
  is_active?: boolean
  sort_order?: number
  reference_url?: string | null
}

export interface RawClient {
  id: string
  name: string
  rut: string | null
  activity?: string | null
  address?: string | null
  city?: string | null
  created_at?: string
  updated_at?: string
  contacts?: ClientContact[]
}

export interface RawQuotationLineItem {
  id?: string
  category_id: string
  description: string
  unit_name: string
  quantity: number
  days?: number
  unit_price: number
  sort_order?: number
}

export interface RawQuotationCategory {
  category_id: string
  label?: string
  margin_pct?: number
  color?: string
  note?: string
  sort_order?: number
}

export interface RawQuotationTerm {
  term_type: string
  content: string
  sort_order: number
}

export interface RawQuotation {
  id: string
  correlative: string
  client_id: string
  client_name?: string
  contact_id?: string | null
  contact_name?: string | null
  enduser?: string | null
  ref?: string | null
  date?: string
  valid_until?: string | null
  status: QuoteStatus
  oper_state?: OperState | null
  uf_value: number
  iva_pct: number
  notes?: string | null
  version?: number
  created_at: string
  updated_at: string
  kind?: QuotationKind
  equipment_count?: number | null
  equipment_description?: string | null
  frequency?: MtcFrequency | null
  visits_per_year?: number | null
  contract_start_date?: string | null
  usd_value?: number | string | null
  show_uf_equivalent?: boolean
  show_usd_equivalent?: boolean
  display_currency?: 'CLP' | 'UF' | 'USD' | null
  mtc_config?: MtcConfig | null
  invoice_count?: number
  invoice_count_max?: number
  total_con_iva?: number
  invoiced_total?: number
  oc_number?: string | null
  oc_date?: string | null
  oc_conditions?: string | null
  oc_document_name?: string | null
  oc_document_size?: number | null
  loss_reason?: string | null
  loss_competitor?: string | null
  loss_notes?: string | null
  follow_up_date?: string | null
  sent_at?: string | null
  awarded_at?: string | null
  closed_at?: string | null
  version_reason?: string | null
  parent_version_id?: string | null
  approved_by?: string | null
  approved_at?: string | null
  approval_notes?: string | null
  categories?: RawQuotationCategory[]
  line_items?: RawQuotationLineItem[]
  terms?: RawQuotationTerm[]
  totals?: { venta_neta?: number | string }
  venta_neta?: number | string
}

export interface ProjectAssignmentItem {
  project_id: string
  user_id: string
  name: string
  email: string
  assigned_at: string
}

export interface ProjectTask {
  id: string
  project_id: string
  name: string
  description?: string | null
  assignee_id?: string | null
  assignee_name: string | null
  category_id?: CategoryId | null
  start_date: string | null
  end_date: string | null
  progress_pct: number
  status: string
  sort_order?: number
  created_at?: string
  updated_at?: string
}

export interface ProjectTaskPayload {
  name: string
  description?: string | null
  assignee_id?: string | null
  category_id?: CategoryId | null
  start_date?: string | null
  end_date?: string | null
  progress_pct?: number
  status?: string
  sort_order?: number
}

export interface ProjectItemResponse {
  id: string
  quotation_id: string | null
  client_id: string
  client_name?: string
  name: string
  status: 'planning' | 'in_progress' | 'completed' | 'paused' | 'cancelled'
  start_date: string | null
  end_date: string | null
  budget: number
  progress_pct: number
  gasto_real?: number
  saldo?: number
  assignments?: Array<{
    project_id: string
    user_id: string
    name: string
    email: string
    assigned_at: string
  }>
  costs?: Array<{
    id: string
    project_id: string
    category_id: CategoryId | null
    description: string
    quantity: number
    unit_price: number
    created_at: string
    created_by: string | null
  }>
  created_at: string
  updated_at: string
}

export interface ProjectCostPayload {
  category_id?: CategoryId | null
  description: string
  quantity: number
  unit_price: number
}

// ── Mapeos backend ↔ UI ───────────────────────────────────────

function toCatalogItemUI(i: RawCatalogItem): CatalogItemUI {
  return {
    id: i.id,
    desc: i.description,
    unidad: i.unit_name,
    price: Number(i.unit_price),
    ...(i.reference_url ? { url: i.reference_url } : {}),
  }
}

function fromCatalogItemUI(catId: CategoryId, i: CatalogItemUI, sortOrder = 0) {
  return {
    category_id: catId,
    description: i.desc,
    unit_name: i.unidad,
    unit_price: i.price,
    sort_order: sortOrder,
    reference_url: i.url?.trim() || null,
  }
}

function toMasterContact(ct: ClientContact): MasterContact {
  return {
    id: ct.id,
    name: ct.name ?? '',
    cargo: ct.cargo ?? '',
    email: ct.email ?? '',
    phone: ct.phone ?? '',
    is_primary: !!ct.is_primary,
  }
}

// Payload de un contacto para el backend. Solo el marcado como principal manda
// is_primary=true: el backend desmarca al resto del cliente cuando llega uno.
function contactPayload(ct: MasterContact) {
  return {
    name: ct.name.trim(),
    cargo: ct.cargo.trim() || null,
    email: ct.email.trim() || null,
    phone: ct.phone.trim() || null,
    is_primary: ct.is_primary,
  }
}

// Contactos con nombre, con exactamente un principal (el marcado, o el primero).
function normalizeContacts(contacts: MasterContact[] | undefined): MasterContact[] {
  const valid = (contacts ?? []).filter(ct => ct.name.trim())
  const primaryIdx = Math.max(
    0,
    valid.findIndex(ct => ct.is_primary)
  )
  return valid.map((ct, i) => ({ ...ct, is_primary: i === primaryIdx }))
}

// Fila de electrical_catalog_items tal como la devuelve el backend.
interface ElectricalCatalogRow {
  id: string
  description: string
  unit_name: string
  unit_price: number
}

// "Materiales Eléctricos" vive en su propia tabla, sin category_id.
function fromElectricalItemUI(i: CatalogItemUI, sortOrder = 0) {
  return {
    description: i.desc,
    unit_name: i.unidad,
    unit_price: i.price,
    sort_order: sortOrder,
  }
}

function toMasterClient(c: RawClient): MasterClient {
  const contacts: MasterContact[] = (c.contacts ?? []).map(toMasterContact)
  const primary: Partial<MasterContact> = contacts.find(ct => ct.is_primary) ?? contacts[0] ?? {}
  return {
    id: c.id,
    name: c.name ?? '',
    rut: c.rut ?? '',
    activity: c.activity ?? '',
    address: c.address ?? '',
    city: c.city ?? '',
    contact: primary.name ?? '',
    cargo: primary.cargo ?? '',
    email: primary.email ?? '',
    phone: primary.phone ?? '',
    contacts,
    created_at: c.created_at ?? '',
    updated_at: c.updated_at ?? '',
  }
}

function quotationVentaNeta(q: RawQuotation): number {
  return Number(q.totals?.venta_neta ?? q.venta_neta ?? 0) || 0
}

function toMasterQuotation(q: RawQuotation): MasterQuotation {
  // Reconstruir categorías desde quotation_categories
  const catMap: Record<string, RawQuotationCategory> = {}
  for (const qc of q.categories ?? []) catMap[qc.category_id] = qc

  const catIds: CategoryId[] = ['mo', 'log', 'mat', 'rep', 'ins', 'mec', 'ele', 'cu']

  const defaultCatMeta: Record<CategoryId, { label: string; color: string }> = {
    mo: { label: 'Mano de Obra Especializada', color: '#1e293b' },
    log: { label: 'Logística y Operación', color: '#475569' },
    mat: { label: 'Provisión de Materiales', color: '#1e3a8a' },
    rep: { label: 'Suministro Equipos o Repuestos', color: '#312e81' },
    ins: { label: 'Insumos Industriales y Gases', color: '#164e63' },
    mec: { label: 'Materiales Mecánico', color: '#7c2d12' },
    ele: { label: 'Materiales Eléctricos', color: '#a16207' },
    cu: { label: 'Piping de Cobre', color: '#b45309' },
  }

  const defaultMargins: Record<string, number> = {
    mo: 35,
    log: 30,
    mat: 30,
    rep: 30,
    ins: 30,
    mec: 30,
    ele: 30,
    cu: 30,
  }

  const categories: CostCategory[] = catIds.map(cid => {
    const qc = catMap[cid]
    return {
      id: cid,
      label: qc?.label ?? defaultCatMeta[cid].label,
      margin: qc?.margin_pct ?? defaultMargins[cid] ?? 30,
      color: qc?.color ?? defaultCatMeta[cid].color,
      showDetails: false,
      showValues: false,
      note: qc?.note ?? '',
      collapsed: cid !== 'mo',
    }
  })

  // Reconstruir items desde quotation_line_items
  const items: Record<CategoryId, CostItem[]> = {
    mo: [],
    log: [],
    mat: [],
    rep: [],
    ins: [],
    mec: [],
    ele: [],
    cu: [],
  }
  for (const li of q.line_items ?? []) {
    const cid = li.category_id as CategoryId
    if (!items[cid]) items[cid] = []
    items[cid].push({
      id: li.id ?? '',
      desc: li.description,
      unidad: li.unit_name,
      cant: li.quantity,
      unit: li.unit_price,
      days: li.days,
    })
  }

  // Reconstruir scope / exclusions / commercial desde quotation_terms
  const scope: string[] = []
  const exclusions: string[] = []
  const commercial: string[] = []
  for (const t of (q.terms ?? []).sort(
    (a: RawQuotationTerm, b: RawQuotationTerm) => a.sort_order - b.sort_order
  )) {
    if (t.term_type === 'scope') scope.push(t.content)
    if (t.term_type === 'exclusion') exclusions.push(t.content)
    if (t.term_type === 'commercial') commercial.push(t.content)
  }

  return {
    id: q.id,
    correlative: q.correlative,
    client_id: q.client_id,
    client_name: q.client_name ?? '',
    contact_id: q.contact_id ?? null,
    contact: q.contact_name ?? '',
    enduser: q.enduser ?? '',
    ref: q.ref ?? '',
    date: (q.date ?? '').slice(0, 10),
    valid_until: q.valid_until ?? null,
    status: q.status,
    operState: q.oper_state ?? null,
    uf: q.uf_value,
    iva: q.iva_pct,
    notes: q.notes ?? null,
    version: q.version ?? 1,
    categories,
    items,
    scope,
    exclusions,
    commercial,
    total: quotationVentaNeta(q),
    created_at: q.created_at,
    updated_at: q.updated_at,
    kind: q.kind ?? 'project',
    equipment_count: q.equipment_count ?? null,
    equipment_description: q.equipment_description ?? null,
    frequency: q.frequency ?? null,
    visits_per_year: q.visits_per_year ?? null,
    contract_start_date: q.contract_start_date ?? null,
    usd: Number(q.usd_value) || 0,
    show_uf_equivalent: Boolean(q.show_uf_equivalent),
    show_usd_equivalent: Boolean(q.show_usd_equivalent),
    display_currency: q.display_currency ?? 'CLP',
    mtc_config: q.mtc_config ?? null,
    mtc_active_system: 0,
    invoice_count: Number(q.invoice_count) || 0,
    invoice_count_max: Number(q.invoice_count_max) || 1,
    total_con_iva: Number(q.total_con_iva) || 0,
    invoiced_total: Number(q.invoiced_total) || 0,
    oc_number: q.oc_number ?? null,
    oc_date: q.oc_date ?? null,
    oc_conditions: q.oc_conditions ?? null,
    oc_document_name: q.oc_document_name ?? null,
    oc_document_size: q.oc_document_size ?? null,
    loss_reason: q.loss_reason ?? null,
    loss_competitor: q.loss_competitor ?? null,
    loss_notes: q.loss_notes ?? null,
    follow_up_date: q.follow_up_date ?? null,
    sent_at: q.sent_at ?? null,
    awarded_at: q.awarded_at ?? null,
    closed_at: q.closed_at ?? null,
    version_reason: q.version_reason ?? null,
    parent_version_id: q.parent_version_id ?? null,
    approved_by: q.approved_by ?? null,
    approved_at: q.approved_at ?? null,
    approval_notes: q.approval_notes ?? null,
  }
}

function fromMasterQuotation(q: MasterQuotation) {
  const categories = q.categories.map((c, idx) => ({
    category_id: c.id,
    label: c.label,
    margin_pct: c.margin,
    color: c.color,
    note: c.note,
    sort_order: idx,
  }))

  const line_items: Array<{
    id?: string
    category_id: CategoryId
    description: string
    unit_name: string
    quantity: number
    days: number
    unit_price: number
    sort_order: number
  }> = []
  for (const cid of Object.keys(q.items) as CategoryId[]) {
    q.items[cid].forEach((item, idx) => {
      if (!item.desc?.trim()) return // omite filas sin descripción (fallarían min(1))
      line_items.push({
        id: item.id,
        category_id: cid,
        description: item.desc,
        unit_name: item.unidad,
        quantity: item.cant,
        days: item.days ?? 1,
        unit_price: item.unit,
        sort_order: idx,
      })
    })
  }

  const terms: Array<{
    term_type: TermType
    content: string
    sort_order: number
  }> = [
    ...q.scope
      .filter(c => c?.trim())
      .map((c, i) => ({ term_type: 'scope' as const, content: c, sort_order: i })),
    ...q.exclusions
      .filter(c => c?.trim())
      .map((c, i) => ({ term_type: 'exclusion' as const, content: c, sort_order: i })),
    ...q.commercial
      .filter(c => c?.trim())
      .map((c, i) => ({ term_type: 'commercial' as const, content: c, sort_order: i })),
  ]

  return {
    correlative: q.correlative,
    client_id: q.client_id,
    contact_id: q.contact_id ?? null,
    enduser: q.enduser,
    ref: q.ref,
    date: q.date,
    valid_until: q.valid_until || null,
    status: q.status,
    oper_state: q.operState?.trim() ? q.operState : null,
    uf_value: q.uf,
    iva_pct: q.iva,
    notes: q.notes || null,
    version: q.version || 1,
    categories,
    line_items,
    terms,
    kind: q.kind ?? 'project',
    equipment_count: q.equipment_count ?? null,
    equipment_description: q.equipment_description ?? null,
    frequency: q.frequency ?? null,
    visits_per_year: q.visits_per_year ?? null,
    contract_start_date: q.contract_start_date || null,
    usd_value: q.usd || 0,
    show_uf_equivalent: Boolean(q.show_uf_equivalent),
    show_usd_equivalent: Boolean(q.show_usd_equivalent),
    display_currency: q.display_currency,
    mtc_config: q.kind === 'maintenance' ? (q.mtc_config ?? null) : null,
  }
}

export interface ImportQuotationReport {
  cliente: { accion: 'existente' | 'creado'; client_id: string }
  uf: { valor: number; fuente: 'mindicador' | 'manual' }
  lineas_total: number
  lineas_vinculadas_catalogo: number
  lineas_sin_match: Array<{ descripcion: string; motivo: 'sin_match' | 'ambiguo' | string }>
  advertencias: string[]
}

export interface ImportQuotationResult {
  quotation: MasterQuotation
  reporte_importacion: ImportQuotationReport
}

// ── Cubicador (espejo de backend/src/cubicador/types.ts y ejecutar.ts) ──
export interface CubicadorSupuesto {
  clave: string
  texto: string
  critico: boolean
}

export type CubicadorCategoria = 'mo' | 'log' | 'mat' | 'rep' | 'ins' | 'mec' | 'ele' | 'cu'

export interface CubicadorItem {
  id: string
  categoria: CubicadorCategoria
  descripcion: string
  unidad: string
  cantidad: number
  dias: number
  formula: string
  precio_unitario: number | null
  fuente: 'catalogo' | 'cache' | 'tienda' | null
  tienda?: string
  fuente_url?: string
  estado_precio: 'pendiente' | 'con_precio' | 'sin_precio'
}

export interface CubicadorResultado {
  items: CubicadorItem[]
  supuestos: CubicadorSupuesto[]
  advertencias: string[]
  dotacion: {
    personas: number
    dias: number
    hh_calculadas: number
    hh_cotizadas: number
    holgura_hh: number
  } | null
}

export interface CubicadorCompuerta {
  respondidas: number
  requeridas: number
  habilitado: boolean
  faltantes: string[]
  siguientes: string[]
  motivo?: string
}

export interface EstadoCubicador {
  borrador_id: string
  perfil: 'hvac' | 'cierre_metalico'
  estado: 'entrevista' | 'cubicado' | 'ingresado' | 'cancelado'
  compuerta: CubicadorCompuerta
  datos_completos: number
  datos_totales: number
  resultado: CubicadorResultado | null
  precios_pendientes: number
}

// ── Chatbot ───────────────────────────────────────────────────
export interface ChatbotRule {
  id: string
  rule_key: string
  value: unknown
  unit: string | null
  notes: string | null
  created_at: string
}

export interface ChatbotProactiveNote {
  kind: 'precio_desactualizado' | 'patron_cliente'
  text: string
}

// Escritura que el agente propuso y que espera confirmación del usuario.
export interface ChatPendingAction {
  id: string
  tool: string
  summary: string
  expires_at: string
}

export interface ChatMessageResponse {
  reply: string
  pasos?: string[]
  steps?: Array<{ tool: string; summary: string; durationMs?: number }>
  notas?: ChatbotProactiveNote[]
  acciones_pendientes?: ChatPendingAction[]
  quotation?: MasterQuotation
  reporte_importacion?: ImportQuotationReport
  rule?: ChatbotRule
  material?: string
  precio_medio?: number
  muestras?: Array<{ precio: number; fuente_url: string; tienda: string }>
  advertencia?: string | null
  cubicador?: EstadoCubicador
  /** Orquestación: tarea creada, modo usado, aviso y acciones de pantalla. */
  run?: RunView
  modo?: 'orq' | 'basico'
  aviso?: string
  ui_actions?: UiAction[]
}

export interface RunPregunta {
  id: string
  texto: string
  opciones: string[]
}

export type UiAction =
  { type: 'abrir'; page: string; id?: string } | { type: 'pdf'; quotationId: string }

export interface RunView {
  id: string
  status:
    | 'planning'
    | 'waiting_answers'
    | 'queued'
    | 'running'
    | 'needs_input'
    | 'done'
    | 'budget_exhausted'
    | 'error'
    | 'cancelled'
  plan?:
    | { tipo: 'directa' }
    | { tipo: 'plan'; resumen: string; pasos: string[]; preguntas: RunPregunta[] }
  pasos: string[]
  reply?: string
  aviso?: string
  acciones_pendientes?: ChatPendingAction[]
  ui_actions?: UiAction[]
  cost_usd: number
  updated_at: string
}

export interface ChatActionResponse {
  reply: string
  quotation?: MasterQuotation
  rule?: ChatbotRule
  /** Estado del cubicador tras confirmar (p. ej. 'ingresado'): la tarjeta lo muestra. */
  cubicador?: EstadoCubicador
}

export interface ChatRecentTurn {
  role: 'user' | 'bot'
  text: string
}

export interface CommercialBriefingAlert {
  type: 'expiring_quotation' | 'pending_oc' | 'pending_invoice'
  severity: 'low' | 'medium' | 'high'
  title: string
  detail: string
  quotationId?: string
  correlative?: string
}

export interface CommercialBriefingResponse {
  date: string
  totalAlerts: number
  expiringQuotations: Array<{
    id: string
    correlative: string
    clientName: string
    validUntil: string
    totalClp: number
    daysRemaining: number
  }>
  awardedMissingOc: Array<{
    id: string
    correlative: string
    clientName: string
    totalClp: number
  }>
  pendingBilling: Array<{
    id: string
    correlative: string
    clientName: string
    remainingBalanceClp: number
  }>
  alerts: CommercialBriefingAlert[]
  executiveSummary: string
}

// ── Facturas ──────────────────────────────────────────────────
// Espejo del payment_state calculado por v_invoice_balance (ver
// backend/src/api/invoices.ts).
export type InvoicePaymentState =
  'al_dia' | 'por_vencer' | 'vencida' | 'parcial' | 'parcial_vencida' | 'pagada' | 'anulada'

export interface Invoice {
  id: string
  // null = "Pendiente" (folio real del SII aún no ingresado a mano). El
  // texto "Pendiente N° X" es solo una etiqueta de UI, no se guarda así.
  number: string | null
  status: 'draft' | 'issued' | 'paid' | 'cancelled'
  client_id: string
  client_name: string | null
  quotation_id: string | null
  quotation_correlative: string | null
  date: string
  due_date: string | null
  payment_term: string
  doc_type: string
  total_amount: string | number
  paid_amount: string | number | null
  balance: string | number | null
  days_overdue: number | null
  payment_state: InvoicePaymentState | null
  observations: string | null
  follow_up_date: string | null
  is_factored: boolean
  factoring_company: string | null
  factoring_type: string | null
  sii_document_name: string | null
  sii_document_size: number | null
}

export interface InvoicePayment {
  id: string
  paid_at: string
  amount: string | number
  method: string
  reference: string | null
  observations: string | null
  created_by_name: string | null
}

export interface InvoiceFactoring {
  id: string
  company: string
  type: string | null
  status: string
  ceded_at: string | null
  advance_amount: string | number
  rate_pct: string | number | null
  cost_amount: string | number
  expected_settle_at: string | null
  settled_at: string | null
  observations: string | null
}

export interface InvoiceDetail extends Invoice {
  items: unknown[]
  payments: InvoicePayment[]
  factoring: InvoiceFactoring | null
}

export interface InvoiceSummary {
  by_state: Partial<Record<InvoicePaymentState, { count: number; balance: number }>>
  total_outstanding: number
}

export interface InvoiceCreatePayload {
  project_id?: string | null
  quotation_id?: string | null
  client_id: string
  number?: string
  date: string
  payment_term?: string | null
  due_date?: string | null
  doc_type?: string
  items: Array<{ description: string; quantity: number; unit_price: number }>
}

export interface InvoiceFollowUpPayload {
  number?: string | null
  observations: string | null
  follow_up_date: string | null
  due_date?: string | null
  payment_term?: string | null
}

export interface InvoiceStatusPayload {
  status: string
  is_factored?: boolean | null
}

export interface InvoicePaymentPayload {
  amount: number
  method: string | null
  paid_at: string
  reference: string | null
  observations?: string | null
}

export interface InvoiceFactoringPayload {
  type: string | null
  company: string
  ceded_at?: string | null
  advance_amount?: number
  rate_pct?: number | null
  cost_amount?: number
  expected_settle_at?: string | null
  settled_at?: string | null
  status?: string | null
  observations?: string | null
}

// ── API pública ───────────────────────────────────────────────

export const api = {
  // ── Auth ────────────────────────────────────────────────────
  login: async (email: string, password: string): Promise<LoginResponse> => {
    const data = await post<LoginResponse>('/api/auth/login', { email, password })
    localStorage.setItem('authToken', data.token)
    localStorage.setItem('refreshToken', data.refresh_token)
    localStorage.setItem('user', JSON.stringify(data.user))
    return data
  },

  me: () => get<User>('/api/auth/me'),

  logout: async () => {
    const rt = localStorage.getItem('refreshToken')
    if (rt) {
      // Best-effort: si falla (red caída, etc.) igual se limpia la sesión local.
      await post('/api/auth/logout', { refresh_token: rt }).catch(() => {})
    }
    clearAuth()
  },

  logoutAll: async () => {
    await post('/api/auth/logout-all', {}).catch(() => {})
    clearAuth()
  },

  // ── Config ──────────────────────────────────────────────────
  getConfig: () => get<Record<string, string>>('/api/config'),

  // ── Catálogo ────────────────────────────────────────────────
  getCatalog: async (): Promise<CatalogsUI> => {
    const raw = await get<Record<CategoryId, RawCatalogItem[]>>('/api/catalog')
    const result = {} as CatalogsUI
    for (const cid of Object.keys(raw) as CategoryId[]) {
      result[cid] = (raw[cid] ?? []).map(toCatalogItemUI)
    }
    return result
  },

  createCatalogItem: async (catId: CategoryId, item: CatalogItemUI, sortOrder = 0) => {
    const raw = await post<RawCatalogItem>(
      '/api/catalog',
      fromCatalogItemUI(catId, item, sortOrder)
    )
    return toCatalogItemUI(raw)
  },

  updateCatalogItem: async (id: string, catId: CategoryId, item: CatalogItemUI) => {
    const raw = await put<RawCatalogItem>(`/api/catalog/${id}`, fromCatalogItemUI(catId, item))
    return toCatalogItemUI(raw)
  },

  deleteCatalogItem: (id: string) => del(`/api/catalog/${id}`),

  // ── Remuneraciones (calculadora de Mano de Obra) ─────────────
  getRemuneracionesParametros: () =>
    get<RemuneracionParametrosResponse>('/api/remuneraciones/parametros'),

  putRemuneracionesParametros: (params: RemuneracionParametros) =>
    put<RemuneracionParametrosResponse>('/api/remuneraciones/parametros', params),

  calcularRemuneracion: (inputs: PerfilInputs, params?: RemuneracionParametros) =>
    post<RemuneracionResultado>('/api/remuneraciones/calcular', { inputs, params }),

  getRemuneracionesPerfiles: () => get<PerfilGuardado[]>('/api/remuneraciones/perfiles'),

  guardarRemuneracionPerfil: (catalogItemId: string, inputs: PerfilInputs) =>
    put<PerfilGuardado>(`/api/remuneraciones/perfiles/${catalogItemId}`, inputs),

  recalcularRemuneraciones: () =>
    post<{ actualizados: RecalculoItem[] }>('/api/remuneraciones/recalcular', {}),

  // ── Catálogo — Materiales Eléctricos (tabla propia) ──────────
  getElectricalCatalog: async (): Promise<CatalogItemUI[]> => {
    const raw = await get<ElectricalCatalogRow[]>('/api/electrical-catalog')
    return raw.map(toCatalogItemUI)
  },

  createElectricalItem: async (item: CatalogItemUI, sortOrder = 0) => {
    const raw = await post<ElectricalCatalogRow>(
      '/api/electrical-catalog',
      fromElectricalItemUI(item, sortOrder)
    )
    return toCatalogItemUI(raw)
  },

  updateElectricalItem: async (id: string, item: CatalogItemUI, sortOrder = 0) => {
    const raw = await put<ElectricalCatalogRow>(
      `/api/electrical-catalog/${id}`,
      fromElectricalItemUI(item, sortOrder)
    )
    return toCatalogItemUI(raw)
  },

  deleteElectricalItem: (id: string) => del(`/api/electrical-catalog/${id}`),

  // ── Clientes ────────────────────────────────────────────────
  getClients: async (): Promise<MasterClient[]> => {
    const raw = await get<RawClient[]>('/api/clients')
    return raw.map(toMasterClient)
  },

  createClient: async (c: MasterClient): Promise<MasterClient> => {
    const raw = await post<RawClient>('/api/clients', {
      name: c.name,
      rut: c.rut || null,
      activity: c.activity || null,
      address: c.address || null,
      city: c.city || null,
      contacts: normalizeContacts(c.contacts).map(contactPayload),
    })
    return toMasterClient(raw)
  },

  updateClient: async (c: MasterClient): Promise<MasterClient> => {
    // Actualizar datos del cliente
    await put(`/api/clients/${c.id}`, {
      name: c.name,
      rut: c.rut || null,
      activity: c.activity || null,
      address: c.address || null,
      city: c.city || null,
    })
    // Sincronizar la lista de contactos: actualizar los existentes, crear los
    // nuevos y borrar los que el usuario quitó del formulario.
    const desired = normalizeContacts(c.contacts)
    const existing = await get<ClientContact[]>(`/api/clients/${c.id}/contacts`)
    const keepIds = new Set(desired.filter(ct => ct.id).map(ct => ct.id))
    for (const old of existing) {
      if (!keepIds.has(old.id)) await del(`/api/clients/${c.id}/contacts/${old.id}`)
    }
    for (const ct of desired) {
      if (ct.id) await put(`/api/clients/${c.id}/contacts/${ct.id}`, contactPayload(ct))
      else await post(`/api/clients/${c.id}/contacts`, contactPayload(ct))
    }
    // Re-fetch para obtener el estado real guardado en el backend
    const updated = await get<RawClient>(`/api/clients/${c.id}`)
    return toMasterClient(updated)
  },

  deleteClient: (id: string) => del(`/api/clients/${id}`),

  // ── Cotizaciones ────────────────────────────────────────────
  getQuotations: async (): Promise<MasterQuotation[]> => {
    const raw = await getAllPages<RawQuotation>('/api/quotations')
    // Backend SQL devuelve venta_neta plano; el backend JSON-dev devuelve totals.
    // Conservamos ambos formatos para que la columna NETO CLP no vuelva a $0.
    return raw.map(q =>
      toMasterQuotation({
        ...q,
        line_items: [],
        terms: [],
        totals: q.totals ?? { venta_neta: q.venta_neta ?? 0 },
      })
    )
  },

  getQuotation: async (id: string): Promise<MasterQuotation> => {
    const raw = await get<RawQuotation>(`/api/quotations/${id}`)
    return toMasterQuotation(raw)
  },

  createQuotation: async (q: MasterQuotation): Promise<MasterQuotation> => {
    const raw = await post<RawQuotation>('/api/quotations', fromMasterQuotation(q))
    return toMasterQuotation(raw)
  },

  updateQuotation: async (q: MasterQuotation): Promise<MasterQuotation> => {
    const raw = await put<RawQuotation>(`/api/quotations/${q.id}`, fromMasterQuotation(q))
    return toMasterQuotation(raw)
  },

  setQuotationStatus: (id: string, status: string, oper_state?: string) =>
    patch(`/api/quotations/${id}/status`, { status, oper_state }),

  // versionReason solo se envía al crear una nueva versión (-V{n}); la copia normal no lo lleva.
  duplicateQuotation: async (
    id: string,
    correlative: string,
    versionReason?: string
  ): Promise<MasterQuotation> => {
    const body = versionReason ? { correlative, version_reason: versionReason } : { correlative }
    const raw = await post<RawQuotation>(`/api/quotations/${id}/duplicate`, body)
    return toMasterQuotation(raw)
  },

  deleteQuotation: (id: string) => del(`/api/quotations/${id}`),

  importQuotation: async (payload: unknown): Promise<ImportQuotationResult> => {
    const raw = await post<{ quotation: RawQuotation; reporte_importacion: ImportQuotationReport }>(
      '/api/quotations/import',
      payload
    )
    return {
      quotation: toMasterQuotation(raw.quotation),
      reporte_importacion: raw.reporte_importacion,
    }
  },

  // ── Chat ────────────────────────────────────────────────────
  sendChatMessage: async (
    instruction: string,
    quotationId?: string | null,
    recentTurns: ChatRecentTurn[] = [],
    agentMode?: boolean
  ): Promise<ChatMessageResponse> => {
    const raw = await post<Omit<ChatMessageResponse, 'quotation'> & { quotation?: RawQuotation }>(
      '/api/chatbot',
      {
        instruction,
        quotation_id: quotationId ?? null,
        recent_turns: recentTurns,
        ...(agentMode != null ? { agent_mode: agentMode } : {}),
      }
    )
    return { ...raw, quotation: raw.quotation ? toMasterQuotation(raw.quotation) : undefined }
  },

  getRun: (id: string) => get<{ run: RunView }>(`/api/chatbot/runs/${id}`),
  answerRun: (id: string, answers: Record<string, string>) =>
    post<{ run: RunView }>(`/api/chatbot/runs/${id}/answers`, { answers }),
  continueRun: (id: string) => post<{ run: RunView }>(`/api/chatbot/runs/${id}/continue`, {}),
  cancelRun: (id: string) => post<{ run: RunView }>(`/api/chatbot/runs/${id}/cancel`, {}),

  confirmChatbotAction: async (id: string): Promise<ChatActionResponse> => {
    const raw = await post<{
      reply: string
      quotation?: RawQuotation
      rule?: ChatbotRule
      cubicador?: EstadoCubicador
    }>(`/api/chatbot/actions/${id}/confirm`, {})
    return {
      reply: raw.reply,
      rule: raw.rule,
      quotation: raw.quotation ? toMasterQuotation(raw.quotation) : undefined,
      cubicador: raw.cubicador,
    }
  },
  cancelChatbotAction: (id: string) =>
    post<ChatActionResponse>(`/api/chatbot/actions/${id}/cancel`, {}),

  // Botón «Cubicar»: sin LLM; la compuerta la decide el servidor (422 si sigue cerrada).
  cubicarBorrador: (id: string): Promise<EstadoCubicador> =>
    post<EstadoCubicador>(`/api/chatbot/cubicador/${id}/cubicar`, {}),

  // Resuelve un lote de precios pendientes (catálogo, caché y tiendas); repetir mientras
  // `precios_pendientes > 0`.
  resolverPreciosBorrador: (id: string): Promise<EstadoCubicador> =>
    post<EstadoCubicador>(`/api/chatbot/cubicador/${id}/precios`, {}),

  getChatbotRules: (): Promise<{ rules: ChatbotRule[] }> => get('/api/chatbot/rules'),
  getCommercialBriefing: (): Promise<CommercialBriefingResponse> => get('/api/chatbot/briefing'),

  // ── Proyectos ───────────────────────────────────────────────
  getProjects: () => get<ProjectItemResponse[]>('/api/projects'),
  getProject: (id: string) => get<ProjectItemResponse>(`/api/projects/${id}`),
  createProject: (data: Partial<ProjectItemResponse>) =>
    post<ProjectItemResponse>('/api/projects', data),
  updateProject: (id: string, data: Partial<ProjectItemResponse>) =>
    put<ProjectItemResponse>(`/api/projects/${id}`, data),
  deleteProject: (id: string) => del<{ ok: boolean }>(`/api/projects/${id}`),
  addProjectCost: (projectId: string, cost: ProjectCostPayload) =>
    post<ExecutionCost>(`/api/projects/${projectId}/costs`, cost),
  updateProjectCost: (projectId: string, costId: string, cost: Partial<ProjectCostPayload>) =>
    put<ExecutionCost>(`/api/projects/${projectId}/costs/${costId}`, cost),
  deleteProjectCost: (projectId: string, costId: string) =>
    del<{ ok: boolean }>(`/api/projects/${projectId}/costs/${costId}`),
  assignUser: (projectId: string, userId: string) =>
    post<ProjectAssignmentItem>(`/api/projects/${projectId}/assignments`, { user_id: userId }),
  removeAssignment: (projectId: string, userId: string) =>
    del<{ ok: boolean }>(`/api/projects/${projectId}/assignments/${userId}`),
  getTasks: (projectId: string) => get<ProjectTask[]>(`/api/projects/${projectId}/tasks`),
  createTask: (projectId: string, data: ProjectTaskPayload) =>
    post<ProjectTask>(`/api/projects/${projectId}/tasks`, data),
  updateTask: (projectId: string, taskId: string, data: Partial<ProjectTaskPayload>) =>
    put<ProjectTask>(`/api/projects/${projectId}/tasks/${taskId}`, data),
  deleteTask: (projectId: string, taskId: string) =>
    del<{ ok: boolean }>(`/api/projects/${projectId}/tasks/${taskId}`),

  // ── Facturas ────────────────────────────────────────────────
  // El saldo y el estado de cobranza vienen calculados desde
  // v_invoice_balance: el front nunca los recalcula ni los guarda.
  getInvoices: (params?: { state?: string; client_id?: string }) => {
    const qs = new URLSearchParams()
    if (params?.state) qs.set('state', params.state)
    if (params?.client_id) qs.set('client_id', params.client_id)
    const suffix = qs.toString() ? `?${qs}` : ''
    return get<Invoice[]>(`/api/invoices${suffix}`)
  },
  getInvoice: (id: string) => get<InvoiceDetail>(`/api/invoices/${id}`),
  getInvoiceSummary: () => get<InvoiceSummary>('/api/invoices/summary'),
  createInvoice: (data: InvoiceCreatePayload) => post<Invoice>('/api/invoices', data),
  updateInvoiceFollowUp: (id: string, data: InvoiceFollowUpPayload) =>
    patch<Invoice>(`/api/invoices/${id}/follow-up`, data),
  updateInvoiceStatus: (id: string, data: InvoiceStatusPayload) =>
    patch<Invoice>(`/api/invoices/${id}/status`, data),
  deleteInvoice: (id: string) => del<{ success: boolean }>(`/api/invoices/${id}`),

  getPayments: (invoiceId: string) => get<InvoicePayment[]>(`/api/invoices/${invoiceId}/payments`),
  addPayment: (invoiceId: string, data: InvoicePaymentPayload) =>
    post<InvoicePayment>(`/api/invoices/${invoiceId}/payments`, data),
  deletePayment: (paymentId: string) =>
    del<{ success: boolean }>(`/api/invoices/payments/${paymentId}`),

  saveFactoring: (invoiceId: string, data: InvoiceFactoringPayload) =>
    put<Invoice>(`/api/invoices/${invoiceId}/factoring`, data),
  deleteFactoring: (invoiceId: string) =>
    del<{ success: boolean }>(`/api/invoices/${invoiceId}/factoring`),

  // Sube el PDF SII de una factura. Convierte el File a base64 JSON para no
  // necesitar multipart (sin dependencias adicionales en el backend).
  uploadInvoiceDocument: (id: string, file: File): Promise<Invoice> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = async () => {
        try {
          const base64 = (reader.result as string).split(',')[1]
          resolve(
            await post<Invoice>(`/api/invoices/${id}/document`, {
              data: base64,
              name: file.name,
              size: file.size,
            })
          )
        } catch (e) {
          reject(e)
        }
      }
      reader.onerror = () => reject(new Error('No se pudo leer el archivo'))
      reader.readAsDataURL(file)
    }),

  // Descarga el PDF SII y lo dispara como descarga del navegador.
  downloadInvoiceDocument: async (id: string): Promise<void> => {
    const token = localStorage.getItem('authToken')
    const res = await fetch(`/api/invoices/${id}/document`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) throw new Error('No se pudo descargar el documento')
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download =
      res.headers.get('Content-Disposition')?.match(/filename="(.+)"/)?.[1] ?? 'documento.pdf'
    a.click()
    URL.revokeObjectURL(url)
  },

  // Igual que downloadInvoiceDocument pero devuelve el Blob en vez de
  // disparar la descarga — lo usa el modal de vista previa inline.
  getInvoiceDocumentBlob: async (id: string): Promise<Blob> => {
    const token = localStorage.getItem('authToken')
    const res = await fetch(`/api/invoices/${id}/document`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) throw new Error('No se pudo cargar el documento')
    return res.blob()
  },

  // Configura cuántas facturas puede emitir una cotización Adjudicada (1 o 2).
  updateQuotationBillingSplit: (id: string, invoice_count_max: number) =>
    patch<{ id: string; invoice_count_max: number }>(`/api/quotations/${id}/billing-split`, {
      invoice_count_max,
    }),

  // ── OC (Orden de Compra) / aceptación del cliente ────────────────────────────
  updateQuotationOc: (
    id: string,
    data: { oc_number?: string | null; oc_date?: string | null; oc_conditions?: string | null }
  ) =>
    patch<{
      id: string
      oc_number: string | null
      oc_date: string | null
      oc_conditions: string | null
    }>(`/api/quotations/${id}/oc`, data),

  // Sube el documento de OC. Mismo patrón que uploadInvoiceDocument (base64,
  // sin multipart).
  uploadQuotationOcDocument: (
    id: string,
    file: File
  ): Promise<{ id: string; oc_document_name: string | null }> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = async () => {
        try {
          const base64 = (reader.result as string).split(',')[1]
          resolve(
            await post<{ id: string; oc_document_name: string | null }>(
              `/api/quotations/${id}/oc-document`,
              {
                data: base64,
                name: file.name,
                size: file.size,
              }
            )
          )
        } catch (e) {
          reject(e)
        }
      }
      reader.onerror = () => reject(new Error('No se pudo leer el archivo'))
      reader.readAsDataURL(file)
    }),

  // Descarga el documento de OC y lo dispara como descarga del navegador.
  downloadQuotationOcDocument: async (id: string): Promise<void> => {
    const token = localStorage.getItem('authToken')
    const res = await fetch(`/api/quotations/${id}/oc-document`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) throw new Error('No se pudo descargar el documento')
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = res.headers.get('Content-Disposition')?.match(/filename="(.+)"/)?.[1] ?? 'oc.pdf'
    a.click()
    URL.revokeObjectURL(url)
  },

  // ── Pérdida ─────────────────────────────────────────────────────────────────
  updateQuotationLoss: (
    id: string,
    data: { loss_reason: string; loss_competitor?: string | null; loss_notes?: string | null }
  ) => patch<{ id: string }>(`/api/quotations/${id}/loss`, data),

  // ── Seguimiento ──────────────────────────────────────────────────────────────
  updateFollowUpDate: (id: string, follow_up_date: string | null) =>
    patch<{ id: string; follow_up_date: string | null }>(`/api/quotations/${id}/follow-up`, {
      follow_up_date,
    }),

  // ── Milestones ───────────────────────────────────────────────────────────────
  getMilestones: (id: string) =>
    get<{ milestones: InvoiceMilestone[] }>(`/api/quotations/${id}/milestones`),
  saveMilestone: (
    id: string,
    invoiceNumber: 1 | 2,
    data: { description: string; pct_of_total?: number | null }
  ) => put<InvoiceMilestone>(`/api/quotations/${id}/milestones/${invoiceNumber}`, data),
  deleteMilestone: (id: string, invoiceNumber: 1 | 2) =>
    del<{ ok: boolean }>(`/api/quotations/${id}/milestones/${invoiceNumber}`),

  // ── Actividades ───────────────────────────────────────────────────────────────
  getActivities: (id: string) =>
    get<{ activities: QuotationActivity[] }>(`/api/quotations/${id}/activities`),
  createActivity: (id: string, data: { activity_type: string; content: string }) =>
    post<QuotationActivity>(`/api/quotations/${id}/activities`, data),
  deleteActivity: (activityId: string) => del<{ ok: boolean }>(`/api/activities/${activityId}`),

  // ── Version diff ─────────────────────────────────────────────────────────────
  getVersionDiff: (id: string) =>
    get<{ versions: Record<string, unknown>[] }>(`/api/quotations/${id}/version-diff`),

  // ── Aprobación ────────────────────────────────────────────────────────────────
  approveQuotation: (id: string, approval_notes?: string | null) =>
    post<{ id: string; status: string; approved_at: string }>(`/api/quotations/${id}/approve`, {
      approval_notes,
    }),

  // ── Dashboard ───────────────────────────────────────────────
  getKPIs: () => get<Record<string, unknown>>('/api/dashboard/kpis'),
  getAging: () => get<{ aging: AgingTramo[]; timestamp: string }>('/api/dashboard/aging'),
  getCartera: () => get<{ cartera: CarteraData; timestamp: string }>('/api/dashboard/cartera'),
  getCycleTimes: () =>
    get<{ cycle_times: CycleTimes; timestamp: string }>('/api/dashboard/cycle-times'),
  getMarginAnalysis: () =>
    get<{ analysis: MarginAnalysisRow[]; timestamp: string }>('/api/dashboard/margin-analysis'),
}

export default api
