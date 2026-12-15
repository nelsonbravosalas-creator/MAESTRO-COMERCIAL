// ============================================================
// MAESTRO COMERCIAL — Types v2.0
// Alineados con schema.sql v2.0
// ============================================================

// ── Enums ─────────────────────────────────────────────────────
export type UserRole = 'admin' | 'manager' | 'user'
export type CategoryId = 'mo' | 'log' | 'mat' | 'rep' | 'ins' | 'mec' | 'ele' | 'cu'
export type QuoteStatus =
  'Borrador' | 'Emitida' | 'Enviada' | 'Perdida' | 'Adjudicada' | 'Anulada' | 'Cerrada'
export type OperState = 'Pendiente de ejecución' | 'En ejecución' | 'Terminada'
export type ProjectStatus = 'planning' | 'in_progress' | 'completed' | 'paused' | 'cancelled'
export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'cancelled'
export type PaymentCond = 'cash' | 'credit' | 'partial'
export type TermType = 'scope' | 'exclusion' | 'commercial'
export type AuditAction = 'INSERT' | 'UPDATE' | 'DELETE'
export type QuotationKind = 'project' | 'maintenance'
// Estilo del documento imprimible. null/ausente = estándar.
export type DocStyle = 'default' | 'grouped_unit_price'
// Contexto del trabajo (contrato del backend: WorkContext, v:1).
export type WorkTipo = 'correctivo' | 'preventivo' | 'instalacion' | 'mantencion_contrato' | 'otro'
export interface WorkMagnitud {
  clave: string
  valor: number
  unidad: string
}
export interface WorkRecursos {
  dotacion: { rol: string; cantidad: number }[]
  horas: number
  materiales: { desc: string; cantidad: number; unidad: string }[]
  subcontratos: { desc: string; monto_estimado?: number }[]
}
export interface WorkProyeccion {
  generada_en: string
  recursos: WorkRecursos
  justificacion: string
}
export interface WorkContext {
  v: 1
  tipo: WorkTipo
  tipo_otro?: string
  alcance: string
  magnitudes: WorkMagnitud[]
  dias: { plazo: number | null; tipo_plazo: 'corridos' | 'habiles'; terreno: number | null }
  supuestos?: string
  proyeccion?: WorkProyeccion
  recursos_finales?: WorkRecursos
  nota?: string
}
export type MtcFrequency =
  | 'mensual'
  | 'bimestral'
  | 'trimestral'
  | 'cuatrimestral'
  | 'semestral'
  | 'anual'
  | 'especial'
  | 'unico'
export type MtcSchedule = 'habil' | 'inhabil' | 'continuo'

// ── Auth ──────────────────────────────────────────────────────
export interface User {
  id: string
  email: string
  name: string
  role: UserRole
  is_active: boolean
  last_login_at: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export interface LoginRequest {
  email: string
  password: string
}
export interface LoginResponse {
  token: string
  refresh_token: string
  user: User
  expires_in: number
}

// ── App Config ────────────────────────────────────────────────
export interface AppConfig {
  key: string
  value: string
  updated_at: string
  updated_by: string | null
}

// ── Catalog ───────────────────────────────────────────────────
export interface CatalogItem {
  id: string
  category_id: CategoryId
  description: string
  unit_name: string
  unit_price: number
  is_active: boolean
  sort_order: number
  created_at: string
  updated_at: string
}

export type Catalogs = Record<CategoryId, CatalogItem[]>

// ── Clients ───────────────────────────────────────────────────
export interface Client {
  id: string
  name: string
  rut: string | null
  activity: string | null
  address: string | null
  city: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
  created_by: string | null
}

export interface ClientContact {
  id: string
  client_id: string
  name: string
  cargo: string | null
  email: string | null
  phone: string | null
  is_primary: boolean
  created_at: string
  updated_at: string
}

// Cliente con sus contactos (para UI)
export interface ClientWithContacts extends Client {
  contacts: ClientContact[]
}

// ── Quotation ─────────────────────────────────────────────────
export interface Quotation {
  id: string
  correlative: string
  client_id: string
  contact_id: string | null
  enduser: string | null
  ref: string | null
  date: string
  valid_until: string | null
  status: QuoteStatus
  oper_state: OperState | null
  uf_value: number
  iva_pct: number
  notes: string | null
  version: number
  created_at: string
  updated_at: string
  deleted_at: string | null
  created_by: string | null
  // Mantención (kind='maintenance'): contratos de servicio recurrente.
  kind: QuotationKind
  equipment_count: number | null
  equipment_description: string | null
  frequency: MtcFrequency | null
  visits_per_year: number | null
  contract_start_date: string | null
  show_uf_equivalent: boolean
  show_usd_equivalent: boolean
  usd_value: number | null
  mtc_config?: MtcConfig | null
  doc_style?: DocStyle | null
  work_context?: WorkContext | null
}

export interface QuotationCategory {
  id: string
  quotation_id: string
  category_id: CategoryId
  label: string
  margin_pct: number
  color: string | null
  note: string | null
  sort_order: number
}

export interface QuotationLineItem {
  id: string
  quotation_id: string
  category_id: CategoryId
  catalog_item_id: string | null
  description: string
  unit_name: string
  quantity: number
  days: number
  unit_price: number
  sort_order: number
  created_at: string
  updated_at: string
}

export interface QuotationTerm {
  id: string
  quotation_id: string
  term_type: TermType
  content: string
  sort_order: number
}

// Cotización completa (para UI / store local)
export interface QuotationFull extends Quotation {
  client_name: string
  contact_name: string | null
  categories: QuotationCategory[]
  line_items: QuotationLineItem[]
  terms: QuotationTerm[]
}

// Totales calculados (desde v_quotation_totals o calculados en cliente)
export interface QuotationTotals {
  quotation_id: string
  costo_neto: number
  venta_neta: number
  beneficio_bruto: number
  iva_monto: number
  total_con_iva: number
}

// ── Projects ──────────────────────────────────────────────────
export interface Project {
  id: string
  quotation_id: string | null
  client_id: string
  name: string
  status: ProjectStatus
  start_date: string | null
  end_date: string | null
  budget: number
  progress_pct: number
  created_at: string
  updated_at: string
  deleted_at: string | null
  created_by: string | null
}

export interface ProjectAssignment {
  project_id: string
  user_id: string
  assigned_at: string
  assigned_by: string | null
}

export interface ExecutionCost {
  id: string
  project_id: string
  category_id: CategoryId | null
  description: string
  quantity: number
  unit_price: number
  created_at: string
  updated_at: string
  created_by: string | null
}

// Vista gasto real vs presupuesto
export interface ProjectSpending {
  project_id: string
  name: string
  budget: number
  progress_pct: number
  gasto_real: number
  saldo: number
}

// ── Invoices ──────────────────────────────────────────────────
export interface Invoice {
  id: string
  project_id: string | null
  client_id: string
  number: string
  date: string
  payment_cond: PaymentCond
  due_date: string | null
  net_amount: number
  tax_amount: number
  total_amount: number
  is_factored: boolean
  status: InvoiceStatus
  created_at: string
  updated_at: string
  deleted_at: string | null
  created_by: string | null
}

export interface InvoiceItem {
  id: string
  invoice_id: string
  quotation_line_item_id: string | null
  description: string
  quantity: number
  unit_price: number
  sort_order: number
  created_at: string
}

// ── Audit / Sync ──────────────────────────────────────────────
export interface AuditLog {
  id: number
  entity_type: string
  entity_id: string
  action: AuditAction
  old_data: Record<string, unknown> | null
  new_data: Record<string, unknown> | null
  user_id: string | null
  ip_address: string | null
  created_at: string
}

export interface SyncEvent {
  id: number
  client_uid: string
  entity_type: string
  entity_id: string
  action: AuditAction
  payload: Record<string, unknown>
  server_seq: number | null
  applied_at: string | null
  conflict: boolean
  created_at: string
}

// ── API helpers ───────────────────────────────────────────────
export interface ApiResponse<T> {
  data: T
  message: string
  timestamp: string
}

export interface ApiError {
  error: string
  message: string
  timestamp: string
}

export interface PaginatedResponse<T> {
  data: T[]
  total: number
  page: number
  page_size: number
}

// ============================================================
// TIPOS UI (store interno + componentes)
// Denormalizados para facilitar rendering sin JOIN en cliente
// ============================================================

// Ítem de catálogo tal como lo usa el store y los componentes
export interface CatalogItemUI {
  id?: string // UUID del backend (undefined en ítems nuevos aún no sincronizados)
  desc: string
  unidad: string
  price: number
  url?: string // link de referencia del artículo (tienda), para buscarlo rápido
}

export type CatalogsUI = Record<CategoryId, CatalogItemUI[]>

// Contacto de un cliente tal como lo edita la UI. `id` vacío = aún no existe
// en el backend (se crea al guardar el cliente).
export interface MasterContact {
  id: string
  name: string
  cargo: string
  email: string
  phone: string
  is_primary: boolean
}

// Cliente aplanado (Client + ContactoPrimario) para UI
export interface MasterClient {
  id: string
  name: string
  rut: string
  activity: string
  address: string
  city: string
  // Contacto principal denormalizado
  contact: string
  cargo: string
  email: string
  phone: string
  // Todos los contactos del cliente. Opcional porque el store persistido en
  // localStorage puede traer clientes guardados antes de que existiera.
  contacts?: MasterContact[]
  created_at: string
  updated_at: string
}

// Categoría de costo dentro de una cotización
export interface CostCategory {
  id: CategoryId
  label: string
  margin: number // % sobre venta
  color: string
  showDetails: boolean
  showValues: boolean
  note: string
  collapsed: boolean
}

// Línea de costo dentro de una categoría
export interface CostItem {
  id: string
  desc: string
  unidad: string
  cant: number
  unit: number
  days?: number // solo Mano de Obra
  puntoA?: string // Cálculo de Distancias
  puntoB?: string // Cálculo de Distancias
}

export interface MtcConsumableRow {
  id: string
  desc: string
  unidad: string
  per_module: number
  modules: number
  changes_per_year: number
  cost: number // costo unitario CLP
}

export interface MtcConsumables {
  enabled: boolean
  margin: number
  rows: MtcConsumableRow[]
}

export interface MtcSystem {
  id: string
  name: string
  frequency: MtcFrequency
  special_months: number | null
  schedule: MtcSchedule
  currency: 'CLP' | 'UF' | 'USD'
  summary_text: string | null // null = texto generado
  consumables: MtcConsumables
  categories: CostCategory[] | null // null en el sistema cuyo costeo vive en la cotización
  items: Record<CategoryId, CostItem[]> | null
}

export interface MtcConfig {
  v: 1
  summary_mode: boolean
  show_summary_table: boolean
  systems: MtcSystem[] // 1 a 12
}

// Cotización completa tal como la maneja el store
export interface MasterQuotation {
  id: string
  correlative: string
  client_id: string
  client_name: string
  contact_id: string | null
  contact: string
  enduser: string
  ref: string
  date: string
  valid_until: string | null
  status: QuoteStatus
  operState: OperState | null
  uf: number
  iva: number
  notes: string | null
  version: number
  categories: CostCategory[]
  items: Record<CategoryId, CostItem[]>
  scope: string[]
  exclusions: string[]
  commercial: string[]
  total: number
  created_at: string
  updated_at: string
  // Mantención (kind='maintenance'): contratos de servicio recurrente,
  // aparte de las cotizaciones de proyecto puntual ('project', default).
  kind: QuotationKind
  equipment_count: number | null
  equipment_description: string | null
  frequency: MtcFrequency | null
  visits_per_year: number | null
  contract_start_date: string | null
  usd: number
  show_uf_equivalent: boolean
  show_usd_equivalent: boolean
  display_currency: 'CLP' | 'UF' | 'USD'
  invoice_count: number
  invoice_count_max: number
  total_con_iva: number
  invoiced_total: number
  // Mantención: valorizaciones (null = una sola, presentación detallada, sin consumibles)
  mtc_config: MtcConfig | null
  doc_style?: DocStyle | null
  work_context?: WorkContext | null
  mtc_active_system: number // solo local, no se persiste
  // OC (Orden de Compra) u otro medio de aceptación formal del cliente
  oc_number: string | null
  oc_date: string | null
  oc_conditions: string | null
  oc_document_name: string | null
  oc_document_size: number | null
  // Motivo de pérdida
  loss_reason: string | null
  loss_competitor: string | null
  loss_notes: string | null
  // Seguimiento
  follow_up_date: string | null
  // Ciclo comercial
  sent_at: string | null
  awarded_at: string | null
  closed_at: string | null
  // Versión
  version_reason: string | null
  parent_version_id: string | null
  // Aprobación
  approved_by: string | null
  approved_at: string | null
  approval_notes: string | null
}

export interface InvoiceMilestone {
  id: string
  quotation_id: string
  invoice_number: 1 | 2
  description: string
  pct_of_total: number | null
}

export interface QuotationActivity {
  id: string
  quotation_id: string
  activity_type: 'llamada' | 'reunion' | 'correo' | 'nota_interna' | 'otro'
  content: string
  created_by: string | null
  created_at: string
}

export interface AgingTramo {
  tramo: string
  cantidad: number
  monto_pendiente: number
  monto_total: number
}

export interface CarteraData {
  adjudicado_total: number
  pendiente_facturar: number
  facturado_por_cobrar: number
  cobrado_mes: number
}

export interface CycleTimes {
  avg_draft_to_sent: number | null
  avg_sent_to_awarded: number | null
  avg_awarded_to_invoice: number | null
  avg_invoice_to_paid: number | null
}

export interface MarginAnalysisRow {
  id: string
  correlative: string
  client_name: string
  costo_presupuestado: number
  venta_presupuestada: number
  margen_presupuestado: number
  margen_presupuestado_pct: number
  costo_real: number
  margen_real: number
  margen_real_pct: number
}
