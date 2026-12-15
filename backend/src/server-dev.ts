// ============================================================
// MAESTRO COMERCIAL — Dev Server v2.0
// Express + JSON File DB | Alineado con schema v2.0
// ============================================================
import express, { Express, Request, Response, NextFunction } from 'express'
import cors from 'cors'
import bodyParser from 'body-parser'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { randomUUID, randomBytes } from 'crypto'

dotenv.config()

const app: Express = express()
const PORT = process.env.PORT || 3000
// Modo dev-json no usa DATABASE_URL, así que no pasa por config/env.ts (que lo exige).
// Si no hay JWT_SECRET explícito, se genera uno efímero: los tokens no sobreviven
// un reinicio, pero nunca queda un secreto fijo publicado en el código fuente.
const SECRET = process.env.JWT_SECRET || randomBytes(48).toString('base64')

const _dirname =
  typeof __dirname !== 'undefined' ? __dirname : path.dirname(fileURLToPath(import.meta.url))

const DB_PATH = path.join(_dirname, '../db.json')

// ── Tipo DB ───────────────────────────────────────────────────
interface DB {
  app_config: any[]
  users: any[]
  catalog_items: any[]
  electrical_catalog_items: any[]
  clients: any[]
  client_contacts: any[]
  quotations: any[]
  quotation_categories: any[]
  quotation_line_items: any[]
  quotation_terms: any[]
  projects: any[]
  project_assignments: any[]
  execution_costs: any[]
  invoices: any[]
  invoice_items: any[]
  invoice_payments: any[]
  invoice_factoring: any[]
  audit_logs: any[]
  sync_events: any[]
}

const EMPTY_DB: DB = {
  app_config: [],
  users: [],
  catalog_items: [],
  electrical_catalog_items: [],
  clients: [],
  client_contacts: [],
  quotations: [],
  quotation_categories: [],
  quotation_line_items: [],
  quotation_terms: [],
  projects: [],
  project_assignments: [],
  execution_costs: [],
  invoices: [],
  invoice_items: [],
  invoice_payments: [],
  invoice_factoring: [],
  audit_logs: [],
  sync_events: [],
}

// ── IO ────────────────────────────────────────────────────────
const loadDB = (): DB => {
  try {
    return { ...EMPTY_DB, ...JSON.parse(fs.readFileSync(DB_PATH, 'utf-8')) }
  } catch {
    return { ...EMPTY_DB }
  }
}

const saveDB = (db: DB) => {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf-8')
}

const db = loadDB()

// ── Helpers ───────────────────────────────────────────────────
const now = () => new Date().toISOString()
const uid = () => randomUUID()

// Librería "Piping de Cobre": la misma lista que siembra la migración 0029.
const seedPipingCobre = () => {
  if (db.catalog_items.some((i: any) => i.category_id === 'cu')) return
  try {
    const file = path.join(_dirname, 'db', 'data', 'piping-cobre.json')
    const items = JSON.parse(fs.readFileSync(file, 'utf-8')) as any[]
    for (const i of items) {
      db.catalog_items.push({
        id: uid(),
        category_id: 'cu',
        description: i.description,
        unit_name: i.unit_name,
        unit_price: i.unit_price,
        is_active: true,
        sort_order: i.sort_order,
        reference_url: i.reference_url,
        created_at: now(),
        updated_at: now(),
      })
    }
    saveDB(db)
  } catch {
    // sin la lista no hay nada que sembrar
  }
}
seedPipingCobre()

const cfg = (key: string) => db.app_config.find((c: any) => c.key === key)?.value

// ── Facturas: saldo y estado de cobranza ────────────────────────
// Espejo en JS de la vista v_invoice_balance (ver migración 0007). El saldo y
// el estado nunca se guardan: se recalculan siempre a partir de los pagos, tal
// como en Postgres, para que este backend y el real no puedan desincronizarse
// en lo que reportan aunque sí lo hagan en cómo lo calculan.
const TERM_DAYS: Record<string, number> = {
  contado: 0,
  dias_15: 15,
  dias_30: 30,
  dias_60: 60,
  dias_90: 90,
}

const addDaysISO = (dateStr: string, days: number) => {
  const d = new Date(`${dateStr}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const resolveDueDate = (
  date: string,
  paymentTerm: string | null | undefined,
  explicit: string | null | undefined
): string | null => {
  if (explicit) return explicit
  if (!paymentTerm || !(paymentTerm in TERM_DAYS)) return null
  return addDaysISO(date, TERM_DAYS[paymentTerm])
}

function calcInvoiceBalance(inv: any) {
  const paidAmount = db.invoice_payments
    .filter((p: any) => p.invoice_id === inv.id)
    .reduce((s: number, p: any) => s + Number(p.amount), 0)
  const creditedAmount = db.invoices
    .filter(
      (i: any) => i.doc_type === 'nota_credito' && !i.deleted_at && i.credits_invoice_id === inv.id
    )
    .reduce((s: number, i: any) => s + Number(i.total_amount), 0)
  const balance = Number(inv.total_amount) - paidAmount - creditedAmount
  const today = now().slice(0, 10)
  const daysOverdue = inv.due_date
    ? Math.round((Date.parse(today) - Date.parse(inv.due_date)) / 86_400_000)
    : null

  let paymentState: string
  if (inv.status === 'cancelled') paymentState = 'anulada'
  else if (balance <= 0) paymentState = 'pagada'
  else if (paidAmount > 0 && inv.due_date && inv.due_date < today) paymentState = 'parcial_vencida'
  else if (paidAmount > 0) paymentState = 'parcial'
  else if (inv.due_date && inv.due_date < today) paymentState = 'vencida'
  else if (inv.due_date && inv.due_date <= addDaysISO(today, 7)) paymentState = 'por_vencer'
  else paymentState = 'al_dia'

  return {
    paid_amount: paidAmount,
    credited_amount: creditedAmount,
    balance,
    days_overdue: daysOverdue,
    payment_state: paymentState,
  }
}

function decorateInvoice(inv: any) {
  const balance = calcInvoiceBalance(inv)
  const factoring = db.invoice_factoring.find((f: any) => f.invoice_id === inv.id) || null
  return {
    ...inv,
    client_name: db.clients.find((c: any) => c.id === inv.client_id)?.name || null,
    ...balance,
    factoring_id: factoring?.id ?? null,
    factoring_company: factoring?.company ?? null,
    factoring_type: factoring?.type ?? null,
    factoring_status: factoring?.status ?? null,
  }
}

const calcQuotationTotals = (quotationId: string) => {
  const cats = db.quotation_categories.filter((c: any) => c.quotation_id === quotationId)
  const items = db.quotation_line_items.filter((i: any) => i.quotation_id === quotationId)
  const q = db.quotations.find((q: any) => q.id === quotationId)
  if (!q) return null

  let costo_neto = 0
  let venta_neta = 0

  for (const item of items) {
    const cat = cats.find((c: any) => c.category_id === item.category_id)
    const margin = cat ? Math.min(Math.max(Number(cat.margin_pct), 0), 99.99) : 30
    const costo = (item.quantity || 0) * (item.days || 1) * (item.unit_price || 0)
    costo_neto += costo
    venta_neta += costo / (1 - margin / 100)
  }

  const beneficio_bruto = venta_neta - costo_neto
  const iva_monto = venta_neta * ((q.iva_pct || 19) / 100)
  const total_con_iva = venta_neta + iva_monto

  return {
    quotation_id: quotationId,
    costo_neto,
    venta_neta,
    beneficio_bruto,
    iva_monto,
    total_con_iva,
  }
}

const buildQuotationFull = (q: any) => ({
  ...q,
  client_name: db.clients.find((c: any) => c.id === q.client_id)?.name || null,
  contact_name: q.contact_id
    ? db.client_contacts.find((c: any) => c.id === q.contact_id)?.name || null
    : null,
  categories: db.quotation_categories
    .filter((c: any) => c.quotation_id === q.id)
    .sort((a: any, b: any) => a.sort_order - b.sort_order),
  line_items: db.quotation_line_items
    .filter((i: any) => i.quotation_id === q.id)
    .sort((a: any, b: any) => a.sort_order - b.sort_order),
  terms: db.quotation_terms
    .filter((t: any) => t.quotation_id === q.id)
    .sort((a: any, b: any) => a.sort_order - b.sort_order),
  totals: calcQuotationTotals(q.id),
})

// ── Middleware auth inline ────────────────────────────────────
interface AuthReq extends Request {
  user?: any
}

const requireAuth = (req: AuthReq, res: Response, next: NextFunction) => {
  const header = req.headers.authorization
  if (!header) return res.status(401).json({ error: 'Sin token de autorización' })
  try {
    req.user = jwt.verify(header.replace('Bearer ', ''), SECRET)
    next()
  } catch (e: any) {
    return res.status(401).json({
      error: e.name === 'TokenExpiredError' ? 'Token expirado' : 'Token inválido',
    })
  }
}

const requireRole =
  (...roles: string[]) =>
  (req: AuthReq, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role))
      return res.status(403).json({ error: 'Sin permisos suficientes' })
    next()
  }

// ── Express setup ─────────────────────────────────────────────
app.use(
  cors({
    origin: [
      'http://localhost:5173',
      'http://localhost:4173',
      process.env.FRONTEND_URL || '',
    ].filter(Boolean),
    credentials: true,
  })
)
app.use(bodyParser.json({ limit: '10mb' }))
app.use((req: Request, res: Response, next: NextFunction) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`)
  next()
})

// ────────────────────────────────────────────────────────────
// HEALTH
// ────────────────────────────────────────────────────────────
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', mode: 'JSON-DEV', timestamp: now() })
})

// ────────────────────────────────────────────────────────────
// CONFIG
// ────────────────────────────────────────────────────────────
app.get('/api/config', requireAuth, (_req: Request, res: Response) => {
  const config: Record<string, string> = {}
  db.app_config.forEach((c: any) => {
    config[c.key] = c.value
  })
  res.json(config)
})

app.put('/api/config/logo', requireAuth, requireRole('admin'), (req: AuthReq, res: Response) => {
  const dataUrl = String(req.body?.dataUrl ?? '')
  if (
    dataUrl.length > 200_000 ||
    !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(dataUrl)
  ) {
    res.status(400).json({ error: 'Logo debe ser PNG o JPEG en base64' })
    return
  }
  const existing = db.app_config.find((c: any) => c.key === 'company_logo')
  if (existing) {
    existing.value = dataUrl
    existing.updated_at = now()
    existing.updated_by = req.user.id
  } else {
    db.app_config.push({
      key: 'company_logo',
      value: dataUrl,
      updated_at: now(),
      updated_by: req.user.id,
    })
  }
  saveDB(db)
  res.json({ key: 'company_logo', value: dataUrl })
})

app.delete(
  '/api/config/logo',
  requireAuth,
  requireRole('admin'),
  (_req: AuthReq, res: Response) => {
    db.app_config = db.app_config.filter((c: any) => c.key !== 'company_logo')
    saveDB(db)
    res.json({ key: 'company_logo', deleted: true })
  }
)

app.patch('/api/config/:key', requireAuth, requireRole('admin'), (req: AuthReq, res: Response) => {
  const { key } = req.params
  const { value } = req.body
  const existing = db.app_config.find((c: any) => c.key === key)
  if (existing) {
    existing.value = String(value)
    existing.updated_at = now()
    existing.updated_by = req.user.id
  } else {
    db.app_config.push({ key, value: String(value), updated_at: now(), updated_by: req.user.id })
  }
  saveDB(db)
  res.json({ key, value: String(value) })
})

// ────────────────────────────────────────────────────────────
// AUTH
// ────────────────────────────────────────────────────────────
app.post('/api/auth/login', async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body
    if (!email || !password)
      return res.status(400).json({ error: 'Email y contraseña son requeridos' })

    const user = db.users.find(
      (u: any) => u.email.toLowerCase() === email.toLowerCase() && !u.deleted_at
    )
    if (!user || !user.is_active)
      return res
        .status(401)
        .json({ error: 'Unauthorized', message: 'Email o contraseña inválidos' })

    let valid = false
    try {
      valid = await bcrypt.compare(password, user.password_hash)
    } catch {
      // fallback si el hash está corrupto
      valid = false
    }
    if (!valid)
      return res
        .status(401)
        .json({ error: 'Unauthorized', message: 'Email o contraseña inválidos' })

    const payload = { id: user.id, email: user.email, name: user.name, role: user.role }
    const token = jwt.sign(payload, SECRET, { expiresIn: '8h' })
    const refresh_token = jwt.sign(payload, SECRET, { expiresIn: '30d' })

    user.last_login_at = now()
    user.updated_at = now()
    saveDB(db)

    return res.json({
      token,
      refresh_token,
      expires_in: 8 * 60 * 60,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        is_active: user.is_active,
        last_login_at: user.last_login_at,
        created_at: user.created_at,
        updated_at: user.updated_at,
      },
    })
  } catch (e: any) {
    return res.status(500).json({ error: 'Error interno', message: e.message })
  }
})

app.post('/api/auth/refresh', (req: Request, res: Response) => {
  const { refresh_token } = req.body
  if (!refresh_token) return res.status(400).json({ error: 'refresh_token requerido' })
  try {
    const decoded: any = jwt.verify(refresh_token, SECRET)
    const user = db.users.find((u: any) => u.id === decoded.id && !u.deleted_at)
    if (!user || !user.is_active) return res.status(401).json({ error: 'Token inválido' })
    const token = jwt.sign(
      { id: user.id, email: user.email, name: user.name, role: user.role },
      SECRET,
      { expiresIn: '8h' }
    )
    return res.json({ token, expires_in: 8 * 60 * 60 })
  } catch {
    return res.status(401).json({ error: 'Refresh token inválido o expirado' })
  }
})

app.get('/api/auth/me', requireAuth, (req: AuthReq, res: Response) => {
  const user = db.users.find((u: any) => u.id === req.user.id && !u.deleted_at)
  if (!user) return res.status(404).json({ error: 'Usuario no encontrado' })
  const { password_hash, ...safe } = user
  return res.json(safe)
})

// ────────────────────────────────────────────────────────────
// CATÁLOGO
// ────────────────────────────────────────────────────────────
app.get('/api/catalog', requireAuth, (_req: Request, res: Response) => {
  const items = db.catalog_items
    .filter((i: any) => i.is_active !== false)
    .sort((a: any, b: any) => a.sort_order - b.sort_order)

  const grouped: Record<string, any[]> = {
    mo: [],
    log: [],
    mat: [],
    rep: [],
    ins: [],
    mec: [],
    cu: [],
  }
  items.forEach((i: any) => {
    if (grouped[i.category_id]) grouped[i.category_id].push(i)
  })
  res.json(grouped)
})

app.get('/api/catalog/:category_id', requireAuth, (req: Request, res: Response) => {
  const items = db.catalog_items
    .filter((i: any) => i.category_id === req.params.category_id && i.is_active !== false)
    .sort((a: any, b: any) => a.sort_order - b.sort_order)
  res.json(items)
})

app.post(
  '/api/catalog',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthReq, res: Response) => {
    const { category_id, description, unit_name, unit_price, sort_order, reference_url } = req.body
    if (!category_id || !description || !unit_name)
      return res.status(400).json({ error: 'category_id, description y unit_name son requeridos' })

    const item = {
      id: uid(),
      category_id,
      description,
      unit_name,
      unit_price: Number(unit_price) || 0,
      is_active: true,
      sort_order: Number(sort_order) || 0,
      reference_url: reference_url || null,
      created_at: now(),
      updated_at: now(),
    }
    db.catalog_items.push(item)
    saveDB(db)
    res.status(201).json(item)
  }
)

app.put(
  '/api/catalog/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: Request, res: Response) => {
    const item = db.catalog_items.find((i: any) => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item no encontrado' })
    Object.assign(item, { ...req.body, id: item.id, updated_at: now() })
    saveDB(db)
    res.json(item)
  }
)

app.delete('/api/catalog/:id', requireAuth, requireRole('admin'), (req: Request, res: Response) => {
  const item = db.catalog_items.find((i: any) => i.id === req.params.id)
  if (!item) return res.status(404).json({ error: 'Item no encontrado' })
  item.is_active = false
  item.updated_at = now()
  saveDB(db)
  res.json({ message: 'Item desactivado' })
})

// ────────────────────────────────────────────────────────────
// CATÁLOGO — MATERIALES ELÉCTRICOS (tabla propia, sin category_id)
// ────────────────────────────────────────────────────────────
app.get('/api/electrical-catalog', requireAuth, (_req: Request, res: Response) => {
  const items = db.electrical_catalog_items
    .filter((i: any) => i.is_active !== false)
    .sort((a: any, b: any) => a.sort_order - b.sort_order)
  res.json(items)
})

app.post(
  '/api/electrical-catalog',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthReq, res: Response) => {
    const { description, unit_name, unit_price, sort_order } = req.body
    if (!description || !unit_name)
      return res.status(400).json({ error: 'description y unit_name son requeridos' })

    // Mismo criterio que el router real: descripción única (sin mayúsculas);
    // si la que choca está borrada (inactiva) se reactiva, si está activa → 409.
    const existing = db.electrical_catalog_items.find(
      i => String(i.description).toLowerCase() === String(description).toLowerCase()
    )
    if (existing?.is_active)
      return res
        .status(409)
        .json({ error: `Ya existe el ítem "${description}" en Materiales Eléctricos` })
    if (existing) {
      Object.assign(existing, {
        description,
        unit_name,
        unit_price: Number(unit_price) || 0,
        sort_order: Number(sort_order) || 0,
        is_active: true,
        updated_at: now(),
      })
      saveDB(db)
      return res.status(201).json(existing)
    }

    const item = {
      id: uid(),
      description,
      unit_name,
      unit_price: Number(unit_price) || 0,
      is_active: true,
      sort_order: Number(sort_order) || 0,
      created_at: now(),
      updated_at: now(),
    }
    db.electrical_catalog_items.push(item)
    saveDB(db)
    res.status(201).json(item)
  }
)

app.put(
  '/api/electrical-catalog/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: Request, res: Response) => {
    const item = db.electrical_catalog_items.find((i: any) => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item no encontrado' })
    Object.assign(item, { ...req.body, id: item.id, updated_at: now() })
    saveDB(db)
    res.json(item)
  }
)

app.delete(
  '/api/electrical-catalog/:id',
  requireAuth,
  requireRole('admin'),
  (req: Request, res: Response) => {
    const item = db.electrical_catalog_items.find((i: any) => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item no encontrado' })
    item.is_active = false
    item.updated_at = now()
    saveDB(db)
    res.json({ message: 'Item desactivado' })
  }
)

// ────────────────────────────────────────────────────────────
// CLIENTES
// ────────────────────────────────────────────────────────────
app.get('/api/clients', requireAuth, (_req: Request, res: Response) => {
  const clients = db.clients
    .filter((c: any) => !c.deleted_at)
    .map((c: any) => ({
      ...c,
      contacts: db.client_contacts.filter((cc: any) => cc.client_id === c.id),
    }))
    .sort((a: any, b: any) => a.name.localeCompare(b.name))
  res.json(clients)
})

app.get('/api/clients/:id', requireAuth, (req: Request, res: Response) => {
  const client = db.clients.find((c: any) => c.id === req.params.id && !c.deleted_at)
  if (!client) return res.status(404).json({ error: 'Cliente no encontrado' })
  res.json({
    ...client,
    contacts: db.client_contacts.filter((cc: any) => cc.client_id === client.id),
  })
})

app.post('/api/clients', requireAuth, (req: AuthReq, res: Response) => {
  const { name, rut, activity, address, city, contacts } = req.body
  if (!name) return res.status(400).json({ error: 'name es requerido' })

  if (rut && db.clients.find((c: any) => c.rut === rut && !c.deleted_at))
    return res.status(409).json({ error: 'Ya existe un cliente con ese RUT' })

  const client = {
    id: uid(),
    name,
    rut: rut || null,
    activity: activity || null,
    address: address || null,
    city: city || null,
    created_at: now(),
    updated_at: now(),
    deleted_at: null,
    created_by: req.user.id,
  }
  db.clients.push(client)

  if (Array.isArray(contacts) && contacts.length > 0) {
    contacts.forEach((ct: any, idx: number) => {
      db.client_contacts.push({
        id: uid(),
        client_id: client.id,
        name: ct.name,
        cargo: ct.cargo || null,
        email: ct.email || null,
        phone: ct.phone || null,
        is_primary: idx === 0,
        created_at: now(),
        updated_at: now(),
      })
    })
  }

  saveDB(db)
  res.status(201).json({
    ...client,
    contacts: db.client_contacts.filter((cc: any) => cc.client_id === client.id),
  })
})

app.put('/api/clients/:id', requireAuth, (req: AuthReq, res: Response) => {
  const client = db.clients.find((c: any) => c.id === req.params.id && !c.deleted_at)
  if (!client) return res.status(404).json({ error: 'Cliente no encontrado' })
  const { name, rut, activity, address, city } = req.body
  Object.assign(client, {
    name: name ?? client.name,
    rut: rut ?? client.rut,
    activity: activity ?? client.activity,
    address: address ?? client.address,
    city: city ?? client.city,
    updated_at: now(),
  })
  saveDB(db)
  res.json({
    ...client,
    contacts: db.client_contacts.filter((cc: any) => cc.client_id === client.id),
  })
})

app.delete(
  '/api/clients/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: Request, res: Response) => {
    const client = db.clients.find((c: any) => c.id === req.params.id && !c.deleted_at)
    if (!client) return res.status(404).json({ error: 'Cliente no encontrado' })
    client.deleted_at = now()
    saveDB(db)
    res.json({ message: 'Cliente eliminado' })
  }
)

// Contactos
app.get('/api/clients/:id/contacts', requireAuth, (req: Request, res: Response) => {
  res.json(db.client_contacts.filter((cc: any) => cc.client_id === req.params.id))
})

app.post('/api/clients/:id/contacts', requireAuth, (req: Request, res: Response) => {
  const client = db.clients.find((c: any) => c.id === req.params.id && !c.deleted_at)
  if (!client) return res.status(404).json({ error: 'Cliente no encontrado' })
  const { name, cargo, email, phone, is_primary } = req.body
  if (!name) return res.status(400).json({ error: 'name es requerido' })
  if (is_primary) {
    db.client_contacts
      .filter((cc: any) => cc.client_id === req.params.id)
      .forEach((cc: any) => {
        cc.is_primary = false
      })
  }
  const contact = {
    id: uid(),
    client_id: req.params.id,
    name,
    cargo: cargo || null,
    email: email || null,
    phone: phone || null,
    is_primary: !!is_primary,
    created_at: now(),
    updated_at: now(),
  }
  db.client_contacts.push(contact)
  saveDB(db)
  res.status(201).json(contact)
})

app.put('/api/clients/:cid/contacts/:id', requireAuth, (req: Request, res: Response) => {
  const contact = db.client_contacts.find(
    (cc: any) => cc.id === req.params.id && cc.client_id === req.params.cid
  )
  if (!contact) return res.status(404).json({ error: 'Contacto no encontrado' })
  Object.assign(contact, {
    ...req.body,
    id: contact.id,
    client_id: contact.client_id,
    updated_at: now(),
  })
  saveDB(db)
  res.json(contact)
})

app.delete('/api/clients/:cid/contacts/:id', requireAuth, (req: Request, res: Response) => {
  const idx = db.client_contacts.findIndex(
    (cc: any) => cc.id === req.params.id && cc.client_id === req.params.cid
  )
  if (idx === -1) return res.status(404).json({ error: 'Contacto no encontrado' })
  // Espejo de backend/src/api/clients.ts: no dejar cotizaciones sin contacto.
  if (
    db.quotations.some(
      (q: { contact_id?: string | null; deleted_at?: string | null }) =>
        q.contact_id === req.params.id && !q.deleted_at
    )
  ) {
    return res.status(409).json({
      error: 'Contact has quotations',
      message:
        'No se puede eliminar un contacto que está asignado a cotizaciones. Cambia el contacto en esas cotizaciones primero.',
    })
  }
  db.client_contacts.splice(idx, 1)
  saveDB(db)
  res.json({ message: 'Contacto eliminado' })
})

// ────────────────────────────────────────────────────────────
// COTIZACIONES
// ────────────────────────────────────────────────────────────
app.get('/api/quotations', requireAuth, (req: Request, res: Response) => {
  const list = db.quotations
    .filter((q: any) => !q.deleted_at)
    .map((q: any) => {
      const totals = calcQuotationTotals(q.id)
      const invoicesForQ = db.invoices.filter(
        (i: any) => i.quotation_id === q.id && !i.deleted_at && i.status !== 'cancelled'
      )
      return {
        ...q,
        client_name: db.clients.find((c: any) => c.id === q.client_id)?.name || null,
        contact_name:
          db.client_contacts.find((cc: { id: string; name: string }) => cc.id === q.contact_id)
            ?.name || null,
        totals,
        // Espejo de los campos top-level que expone el backend real
        // (backend/src/api/quotations.ts) — el frontend los lee así, no
        // anidados bajo `totals`.
        total_con_iva: totals?.total_con_iva ?? 0,
        invoice_count: invoicesForQ.length,
        invoiced_total: invoicesForQ.reduce(
          (s: number, i: any) => s + (Number(i.total_amount) || 0),
          0
        ),
      }
    })
    .sort((a: any, b: any) => b.date.localeCompare(a.date))
  // El backend real pagina por cursor (ver buildPage en backend/src/utils/pagination.ts)
  // y frontend/src/api/api.ts's getAllPages() espera esa forma {data, next_cursor,
  // has_more}. Acá se emula con un cursor de offset simple, ya que la lista
  // completa vive en memoria: así el recorrido de páginas del frontend también
  // se ejercita en desarrollo, no solo contra el backend real.
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200)
  const offset = Math.max(Number(req.query.cursor) || 0, 0)
  const page = list.slice(offset, offset + limit)
  const has_more = offset + limit < list.length
  res.json({
    data: page,
    next_cursor: has_more ? String(offset + limit) : null,
    has_more,
  })
})

app.get('/api/quotations/:id', requireAuth, (req: Request, res: Response) => {
  const q = db.quotations.find((q: any) => q.id === req.params.id && !q.deleted_at)
  if (!q) return res.status(404).json({ error: 'Cotización no encontrada' })
  res.json(buildQuotationFull(q))
})

app.post('/api/quotations', requireAuth, (req: AuthReq, res: Response) => {
  try {
    const {
      correlative,
      client_id,
      contact_id,
      enduser,
      ref,
      date,
      valid_until,
      status,
      oper_state,
      uf_value,
      iva_pct,
      notes,
      categories,
      line_items,
      terms,
      kind,
      equipment_count,
      equipment_description,
      frequency,
      visits_per_year,
      contract_start_date,
      show_uf_equivalent,
      show_usd_equivalent,
      usd_value,
      mtc_config,
    } = req.body

    if (!client_id) return res.status(400).json({ error: 'client_id es requerido' })
    if (!correlative) return res.status(400).json({ error: 'correlative es requerido' })

    if (db.quotations.find((q: any) => q.correlative === correlative))
      return res.status(409).json({ error: 'Correlativo ya existe' })

    const qId = uid()
    const quotation = {
      id: qId,
      correlative,
      client_id,
      contact_id: contact_id || null,
      enduser: enduser || null,
      ref: ref || null,
      date: date || new Date().toISOString().slice(0, 10),
      valid_until: valid_until || null,
      status: status || 'Borrador',
      oper_state: oper_state || null,
      uf_value: Number(uf_value) || Number(cfg('uf_value')) || 39500,
      iva_pct: Number(iva_pct) || Number(cfg('iva_pct')) || 19,
      notes: notes || null,
      version: 1,
      created_at: now(),
      updated_at: now(),
      deleted_at: null,
      created_by: req.user.id,
      // Mantención (kind='maintenance'): contratos de servicio recurrente.
      kind: kind === 'maintenance' ? 'maintenance' : 'project',
      equipment_count: equipment_count ?? null,
      equipment_description: equipment_description ?? null,
      frequency: frequency || null,
      visits_per_year: visits_per_year ?? null,
      contract_start_date: contract_start_date || null,
      show_uf_equivalent: Boolean(show_uf_equivalent),
      show_usd_equivalent: Boolean(show_usd_equivalent),
      mtc_config: mtc_config ?? null,
      usd_value: Number(usd_value) || Number(cfg('dolar_value')) || 950,
      // OC (Orden de Compra) / aceptación del cliente: se completa después,
      // vía PATCH /api/quotations/:id/oc — nunca al crear.
      oc_number: null,
      oc_date: null,
      oc_conditions: null,
    }
    db.quotations.push(quotation)

    // Categorías
    const defaultCats = [
      {
        id: 'mo',
        label: 'Mano de Obra Especializada',
        margin_pct: 35,
        color: '#1e293b',
        sort_order: 0,
      },
      {
        id: 'log',
        label: 'Logística y Operación',
        margin_pct: 30,
        color: '#475569',
        sort_order: 1,
      },
      {
        id: 'mat',
        label: 'Provisión de Materiales',
        margin_pct: 30,
        color: '#1e3a8a',
        sort_order: 2,
      },
      {
        id: 'rep',
        label: 'Suministro Equipos o Repuestos',
        margin_pct: 30,
        color: '#312e81',
        sort_order: 3,
      },
      {
        id: 'ins',
        label: 'Insumos Industriales y Gases',
        margin_pct: 30,
        color: '#164e63',
        sort_order: 4,
      },
    ]
    const catList = Array.isArray(categories) && categories.length > 0 ? categories : defaultCats
    catList.forEach((c: any) => {
      db.quotation_categories.push({
        id: uid(),
        quotation_id: qId,
        category_id: c.category_id || c.id,
        label: c.label,
        margin_pct: Number(c.margin_pct) || Number(c.margin) || 30,
        color: c.color || null,
        note: c.note || null,
        sort_order: Number(c.sort_order) || 0,
      })
    })

    // Líneas
    if (Array.isArray(line_items)) {
      line_items.forEach((i: any, idx: number) => {
        db.quotation_line_items.push({
          id: uid(),
          quotation_id: qId,
          category_id: i.category_id,
          catalog_item_id: i.catalog_item_id || null,
          description: i.description || '',
          unit_name: i.unit_name || i.unidad || 'Und',
          quantity: Number(i.quantity || i.cant) || 0,
          days: Number(i.days) || 1,
          unit_price: Number(i.unit_price || i.unit) || 0,
          sort_order: Number(i.sort_order) || idx,
          created_at: now(),
          updated_at: now(),
        })
      })
    }

    // Términos
    if (Array.isArray(terms)) {
      terms.forEach((t: any, idx: number) => {
        db.quotation_terms.push({
          id: uid(),
          quotation_id: qId,
          term_type: t.term_type,
          content: t.content,
          sort_order: Number(t.sort_order) || idx,
        })
      })
    }

    saveDB(db)
    res.status(201).json(buildQuotationFull(quotation))
  } catch (e: any) {
    res.status(500).json({ error: 'Error interno', message: e.message })
  }
})

app.put('/api/quotations/:id', requireAuth, (req: AuthReq, res: Response) => {
  const q = db.quotations.find((q: any) => q.id === req.params.id && !q.deleted_at)
  if (!q) return res.status(404).json({ error: 'Cotización no encontrada' })

  const {
    client_id,
    contact_id,
    enduser,
    ref,
    date,
    valid_until,
    status,
    oper_state,
    uf_value,
    iva_pct,
    notes,
    categories,
    line_items,
    terms,
    kind,
    equipment_count,
    equipment_description,
    frequency,
    visits_per_year,
    contract_start_date,
    show_uf_equivalent,
    show_usd_equivalent,
    usd_value,
    mtc_config,
  } = req.body

  Object.assign(q, {
    client_id: client_id ?? q.client_id,
    contact_id: contact_id ?? q.contact_id,
    enduser: enduser ?? q.enduser,
    ref: ref ?? q.ref,
    date: date ?? q.date,
    valid_until: valid_until ?? q.valid_until,
    status: status ?? q.status,
    oper_state: oper_state ?? q.oper_state,
    uf_value: uf_value != null ? Number(uf_value) : q.uf_value,
    iva_pct: iva_pct != null ? Number(iva_pct) : q.iva_pct,
    notes: notes ?? q.notes,
    version: q.version + 1,
    updated_at: now(),
    // Mantención (kind='maintenance'): contratos de servicio recurrente.
    kind: kind === 'maintenance' ? 'maintenance' : 'project',
    equipment_count: equipment_count ?? q.equipment_count ?? null,
    equipment_description: equipment_description ?? q.equipment_description ?? null,
    frequency: frequency ?? q.frequency ?? null,
    visits_per_year: visits_per_year ?? q.visits_per_year ?? null,
    contract_start_date: contract_start_date ?? q.contract_start_date ?? null,
    show_uf_equivalent: Boolean(show_uf_equivalent),
    show_usd_equivalent: Boolean(show_usd_equivalent),
    usd_value: usd_value ?? q.usd_value ?? null,
    mtc_config: 'mtc_config' in req.body ? req.body.mtc_config : (q.mtc_config ?? null),
  })

  // Reemplazar categorías si vienen en el body
  if (Array.isArray(categories)) {
    db.quotation_categories = db.quotation_categories.filter((c: any) => c.quotation_id !== q.id)
    categories.forEach((c: any) => {
      db.quotation_categories.push({
        id: uid(),
        quotation_id: q.id,
        category_id: c.category_id || c.id,
        label: c.label,
        margin_pct: Number(c.margin_pct || c.margin) || 30,
        color: c.color || null,
        note: c.note || null,
        sort_order: Number(c.sort_order) || 0,
      })
    })
  }

  // Reemplazar líneas si vienen en el body
  if (Array.isArray(line_items)) {
    db.quotation_line_items = db.quotation_line_items.filter((i: any) => i.quotation_id !== q.id)
    line_items.forEach((i: any, idx: number) => {
      db.quotation_line_items.push({
        id: i.id || uid(),
        quotation_id: q.id,
        category_id: i.category_id,
        catalog_item_id: i.catalog_item_id || null,
        description: i.description || '',
        unit_name: i.unit_name || i.unidad || 'Und',
        quantity: Number(i.quantity || i.cant) || 0,
        days: Number(i.days) || 1,
        unit_price: Number(i.unit_price || i.unit) || 0,
        sort_order: Number(i.sort_order) || idx,
        created_at: i.created_at || now(),
        updated_at: now(),
      })
    })
  }

  // Reemplazar términos si vienen en el body
  if (Array.isArray(terms)) {
    db.quotation_terms = db.quotation_terms.filter((t: any) => t.quotation_id !== q.id)
    terms.forEach((t: any, idx: number) => {
      db.quotation_terms.push({
        id: t.id || uid(),
        quotation_id: q.id,
        term_type: t.term_type,
        content: t.content,
        sort_order: Number(t.sort_order) || idx,
      })
    })
  }

  saveDB(db)
  res.json(buildQuotationFull(q))
})

app.patch('/api/quotations/:id/status', requireAuth, (req: Request, res: Response) => {
  const q = db.quotations.find((q: any) => q.id === req.params.id && !q.deleted_at)
  if (!q) return res.status(404).json({ error: 'Cotización no encontrada' })
  const { status, oper_state } = req.body
  if (status) q.status = status
  if (oper_state) q.oper_state = oper_state
  q.updated_at = now()
  saveDB(db)
  res.json({ id: q.id, status: q.status, oper_state: q.oper_state })
})

// OC (Orden de Compra) / aceptación del cliente. No sube ni baja el
// documento adjunto: este backend de desarrollo tampoco soporta ese flujo
// para el PDF SII de facturas, así que se mantiene la misma omisión acá.
app.patch('/api/quotations/:id/oc', requireAuth, (req: Request, res: Response) => {
  const q = db.quotations.find((q: any) => q.id === req.params.id && !q.deleted_at)
  if (!q) return res.status(404).json({ error: 'Cotización no encontrada' })
  const { oc_number, oc_date, oc_conditions } = req.body
  if (oc_number !== undefined) q.oc_number = oc_number || null
  if (oc_date !== undefined) q.oc_date = oc_date || null
  if (oc_conditions !== undefined) q.oc_conditions = oc_conditions || null
  q.updated_at = now()
  saveDB(db)
  res.json({ id: q.id, oc_number: q.oc_number, oc_date: q.oc_date, oc_conditions: q.oc_conditions })
})

app.post('/api/quotations/:id/duplicate', requireAuth, (req: AuthReq, res: Response) => {
  const src = db.quotations.find((q: any) => q.id === req.params.id && !q.deleted_at)
  if (!src) return res.status(404).json({ error: 'Cotización no encontrada' })

  const { correlative } = req.body
  if (!correlative) return res.status(400).json({ error: 'correlative es requerido' })
  if (db.quotations.find((q: any) => q.correlative === correlative))
    return res.status(409).json({ error: 'Correlativo ya existe' })

  const newId = uid()
  const copy = {
    ...src,
    id: newId,
    correlative,
    status: 'Borrador',
    version: 1,
    created_at: now(),
    updated_at: now(),
  }
  db.quotations.push(copy)

  db.quotation_categories
    .filter((c: any) => c.quotation_id === src.id)
    .forEach((c: any) => db.quotation_categories.push({ ...c, id: uid(), quotation_id: newId }))

  db.quotation_line_items
    .filter((i: any) => i.quotation_id === src.id)
    .forEach((i: any) =>
      db.quotation_line_items.push({
        ...i,
        id: uid(),
        quotation_id: newId,
        created_at: now(),
        updated_at: now(),
      })
    )

  db.quotation_terms
    .filter((t: any) => t.quotation_id === src.id)
    .forEach((t: any) => db.quotation_terms.push({ ...t, id: uid(), quotation_id: newId }))

  saveDB(db)
  res.status(201).json(buildQuotationFull(copy))
})

app.delete(
  '/api/quotations/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: Request, res: Response) => {
    const q = db.quotations.find((q: any) => q.id === req.params.id && !q.deleted_at)
    if (!q) return res.status(404).json({ error: 'Cotización no encontrada' })
    q.deleted_at = now()
    saveDB(db)
    res.json({ message: 'Cotización eliminada' })
  }
)

// ────────────────────────────────────────────────────────────
// PROYECTOS
// ────────────────────────────────────────────────────────────
app.get('/api/projects', requireAuth, (_req: Request, res: Response) => {
  const list = db.projects
    .filter((p: any) => !p.deleted_at)
    .map((p: any) => ({
      ...p,
      client_name: db.clients.find((c: any) => c.id === p.client_id)?.name || null,
      gasto_real: db.execution_costs
        .filter((ec: any) => ec.project_id === p.id)
        .reduce((s: number, ec: any) => s + (ec.quantity || 1) * (ec.unit_price || 0), 0),
    }))
  res.json(list)
})

app.get('/api/projects/:id', requireAuth, (req: Request, res: Response) => {
  const p = db.projects.find((p: any) => p.id === req.params.id && !p.deleted_at)
  if (!p) return res.status(404).json({ error: 'Proyecto no encontrado' })
  const gasto_real = db.execution_costs
    .filter((ec: any) => ec.project_id === p.id)
    .reduce((s: number, ec: any) => s + (ec.quantity || 1) * (ec.unit_price || 0), 0)
  res.json({
    ...p,
    client_name: db.clients.find((c: any) => c.id === p.client_id)?.name || null,
    gasto_real,
    saldo: p.budget - gasto_real,
    costs: db.execution_costs.filter((ec: any) => ec.project_id === p.id),
    assignments: db.project_assignments.filter((a: any) => a.project_id === p.id),
  })
})

app.post('/api/projects', requireAuth, (req: AuthReq, res: Response) => {
  const { quotation_id, client_id, name, status, start_date, end_date, budget } = req.body
  if (!client_id) return res.status(400).json({ error: 'client_id es requerido' })
  const project = {
    id: uid(),
    quotation_id: quotation_id || null,
    client_id,
    name: name || 'Proyecto sin nombre',
    status: status || 'planning',
    start_date: start_date || null,
    end_date: end_date || null,
    budget: Number(budget) || 0,
    progress_pct: 0,
    created_at: now(),
    updated_at: now(),
    deleted_at: null,
    created_by: req.user.id,
  }
  db.projects.push(project)
  saveDB(db)
  res.status(201).json(project)
})

app.put('/api/projects/:id', requireAuth, (req: Request, res: Response) => {
  const p = db.projects.find((p: any) => p.id === req.params.id && !p.deleted_at)
  if (!p) return res.status(404).json({ error: 'Proyecto no encontrado' })
  const { name, status, start_date, end_date, budget, progress_pct } = req.body
  Object.assign(p, {
    name: name ?? p.name,
    status: status ?? p.status,
    start_date: start_date ?? p.start_date,
    end_date: end_date ?? p.end_date,
    budget: budget != null ? Number(budget) : p.budget,
    progress_pct: progress_pct != null ? Number(progress_pct) : p.progress_pct,
    updated_at: now(),
  })
  saveDB(db)
  res.json(p)
})

app.delete(
  '/api/projects/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: Request, res: Response) => {
    const p = db.projects.find((p: any) => p.id === req.params.id && !p.deleted_at)
    if (!p) return res.status(404).json({ error: 'Proyecto no encontrado' })
    p.deleted_at = now()
    saveDB(db)
    res.json({ message: 'Proyecto eliminado' })
  }
)

// Costos de ejecución
app.get('/api/projects/:id/costs', requireAuth, (req: Request, res: Response) => {
  res.json(db.execution_costs.filter((ec: any) => ec.project_id === req.params.id))
})

app.post('/api/projects/:id/costs', requireAuth, (req: AuthReq, res: Response) => {
  const project = db.projects.find((p: any) => p.id === req.params.id && !p.deleted_at)
  if (!project) return res.status(404).json({ error: 'Proyecto no encontrado' })
  const { category_id, description, quantity, unit_price } = req.body
  if (!description) return res.status(400).json({ error: 'description es requerido' })
  const cost = {
    id: uid(),
    project_id: req.params.id,
    category_id: category_id || null,
    description,
    quantity: Number(quantity) || 1,
    unit_price: Number(unit_price) || 0,
    created_at: now(),
    updated_at: now(),
    created_by: req.user.id,
  }
  db.execution_costs.push(cost)
  saveDB(db)
  res.status(201).json(cost)
})

app.delete('/api/projects/:pid/costs/:id', requireAuth, (req: Request, res: Response) => {
  const idx = db.execution_costs.findIndex(
    (ec: any) => ec.id === req.params.id && ec.project_id === req.params.pid
  )
  if (idx === -1) return res.status(404).json({ error: 'Costo no encontrado' })
  db.execution_costs.splice(idx, 1)
  saveDB(db)
  res.json({ message: 'Costo eliminado' })
})

// ────────────────────────────────────────────────────────────
// FACTURAS
// ────────────────────────────────────────────────────────────
// IMPORTANTE: '/summary' tiene que registrarse antes que '/:id' — si no, Express
// lo trata como un id y nunca llega a este handler.
app.get('/api/invoices/summary', requireAuth, (_req: Request, res: Response) => {
  const byState: Record<string, { count: number; balance: number }> = {}
  let totalOutstanding = 0
  db.invoices
    .filter((i: any) => !i.deleted_at && i.doc_type !== 'nota_credito')
    .forEach((i: any) => {
      const { payment_state, balance } = calcInvoiceBalance(i)
      if (!byState[payment_state]) byState[payment_state] = { count: 0, balance: 0 }
      byState[payment_state].count += 1
      byState[payment_state].balance += balance
      if (!['pagada', 'anulada'].includes(payment_state)) totalOutstanding += balance
    })
  res.json({ by_state: byState, total_outstanding: totalOutstanding })
})

app.get('/api/invoices', requireAuth, (req: Request, res: Response) => {
  const { state, client_id } = req.query as { state?: string; client_id?: string }
  let list = db.invoices.filter((i: any) => !i.deleted_at)
  if (client_id) list = list.filter((i: any) => i.client_id === client_id)
  let decorated = list.map(decorateInvoice)
  if (state) decorated = decorated.filter((i: any) => i.payment_state === state)
  res.json(decorated.sort((a: any, b: any) => b.date.localeCompare(a.date)))
})

app.get('/api/invoices/:id', requireAuth, (req: Request, res: Response) => {
  const inv = db.invoices.find((i: any) => i.id === req.params.id && !i.deleted_at)
  if (!inv) return res.status(404).json({ error: 'Factura no encontrada' })
  const items = db.invoice_items.filter((li: any) => li.invoice_id === inv.id)
  const payments = db.invoice_payments
    .filter((p: any) => p.invoice_id === inv.id)
    .map((p: any) => ({
      ...p,
      created_by_name: db.users.find((u: any) => u.id === p.created_by)?.name || null,
    }))
    .sort((a: any, b: any) => b.paid_at.localeCompare(a.paid_at))
  const factoring = db.invoice_factoring.find((f: any) => f.invoice_id === inv.id) || null
  res.json({ ...decorateInvoice(inv), items, payments, factoring })
})

app.post('/api/invoices', requireAuth, (req: AuthReq, res: Response) => {
  const {
    project_id,
    quotation_id,
    client_id,
    number,
    date,
    payment_term,
    due_date,
    doc_type,
    credits_invoice_id,
    observations,
    follow_up_date,
    items,
  } = req.body
  if (!client_id) return res.status(400).json({ error: 'client_id es requerido' })

  let net_amount = 0
  const lineItems: any[] = []

  if (Array.isArray(items)) {
    items.forEach((item: any, idx: number) => {
      if (!item.description) return
      const subtotal = (Number(item.quantity) || 0) * (Number(item.unit_price) || 0)
      net_amount += subtotal
      lineItems.push({
        id: uid(),
        description: item.description,
        quantity: Number(item.quantity) || 1,
        unit_price: Number(item.unit_price) || 0,
        sort_order: Number(item.sort_order ?? idx),
        created_at: now(),
      })
    })
  }

  const iva_pct = Number(cfg('iva_pct')) || 19
  const tax_amount = doc_type === 'factura_exenta' ? 0 : net_amount * (iva_pct / 100)
  const total_amount = net_amount + tax_amount
  // Sin folio autogenerado: si no se ingresa a mano, queda null ("Pendiente
  // N° X" es solo una etiqueta de UI en el frontend).
  const invNumber = number || null
  const invoiceDate = date || new Date().toISOString().slice(0, 10)
  const term = payment_term || 'dias_30'

  const invoice = {
    id: uid(),
    project_id: project_id || null,
    quotation_id: quotation_id || null,
    client_id,
    number: invNumber,
    date: invoiceDate,
    payment_term: term,
    due_date: resolveDueDate(invoiceDate, term, due_date),
    doc_type: doc_type || 'factura_afecta',
    credits_invoice_id: credits_invoice_id || null,
    observations: observations || null,
    follow_up_date: follow_up_date || null,
    net_amount,
    tax_amount,
    total_amount,
    is_factored: false,
    status: 'draft',
    created_at: now(),
    updated_at: now(),
    deleted_at: null,
    created_by: req.user.id,
  }
  db.invoices.push(invoice)
  lineItems.forEach(li => db.invoice_items.push({ ...li, invoice_id: invoice.id }))
  saveDB(db)
  res.status(201).json({ ...decorateInvoice(invoice), items: lineItems })
})

// ── Seguimiento de cobranza ─────────────────────────────────────
app.patch('/api/invoices/:id/follow-up', requireAuth, (req: Request, res: Response) => {
  const inv = db.invoices.find((i: any) => i.id === req.params.id && !i.deleted_at)
  if (!inv) return res.status(404).json({ error: 'Factura no encontrada' })
  const { number, observations, follow_up_date, due_date, payment_term } = req.body
  if (number) inv.number = number
  if (observations !== undefined) inv.observations = observations
  if (follow_up_date !== undefined) inv.follow_up_date = follow_up_date
  if (due_date !== undefined) inv.due_date = due_date
  if (payment_term !== undefined) inv.payment_term = payment_term
  inv.updated_at = now()
  saveDB(db)
  res.json(decorateInvoice(inv))
})

// ── Pagos (abonos) ───────────────────────────────────────────────
app.get('/api/invoices/:id/payments', requireAuth, (req: Request, res: Response) => {
  const payments = db.invoice_payments
    .filter((p: any) => p.invoice_id === req.params.id)
    .map((p: any) => ({
      ...p,
      created_by_name: db.users.find((u: any) => u.id === p.created_by)?.name || null,
    }))
    .sort((a: any, b: any) => b.paid_at.localeCompare(a.paid_at))
  res.json(payments)
})

app.post(
  '/api/invoices/:id/payments',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthReq, res: Response) => {
    const inv = db.invoices.find((i: any) => i.id === req.params.id && !i.deleted_at)
    if (!inv) return res.status(404).json({ error: 'Factura no encontrada' })

    const amount = Number(req.body.amount)
    if (!amount || amount <= 0)
      return res.status(400).json({ error: 'El monto del abono debe ser mayor que cero' })

    const { balance } = calcInvoiceBalance(inv)
    if (amount > balance + 0.01) {
      return res.status(400).json({
        error: 'Payment exceeds balance',
        message: `El abono ($${amount.toLocaleString('es-CL')}) supera el saldo pendiente ($${balance.toLocaleString('es-CL')}).`,
        balance,
      })
    }

    const payment = {
      id: uid(),
      invoice_id: inv.id,
      paid_at: req.body.paid_at || new Date().toISOString().slice(0, 10),
      amount,
      method: req.body.method || 'transferencia',
      reference: req.body.reference || null,
      observations: req.body.observations || null,
      created_at: now(),
      created_by: req.user.id,
    }
    db.invoice_payments.push(payment)

    // El status del documento se marca 'paid' solo cuando el saldo llega a
    // cero, igual que en el backend real — misma historia en ambos lados.
    const after = calcInvoiceBalance(inv)
    if (after.balance <= 0 && inv.status !== 'cancelled') inv.status = 'paid'
    inv.updated_at = now()
    saveDB(db)
    res.status(201).json({
      ...payment,
      created_by_name: db.users.find((u: any) => u.id === payment.created_by)?.name || null,
    })
  }
)

app.delete(
  '/api/invoices/payments/:paymentId',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: Request, res: Response) => {
    const idx = db.invoice_payments.findIndex((p: any) => p.id === req.params.paymentId)
    if (idx === -1) return res.status(404).json({ error: 'Abono no encontrado' })
    const [payment] = db.invoice_payments.splice(idx, 1)

    // Al revertir un abono la factura deja de estar pagada.
    const inv = db.invoices.find((i: any) => i.id === payment.invoice_id)
    if (inv && inv.status === 'paid') {
      const { balance } = calcInvoiceBalance(inv)
      if (balance > 0) {
        inv.status = 'issued'
        inv.updated_at = now()
      }
    }
    saveDB(db)
    res.json({ message: 'Abono eliminado' })
  }
)

// ── Factoring / confirming ───────────────────────────────────────
app.put(
  '/api/invoices/:id/factoring',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthReq, res: Response) => {
    const inv = db.invoices.find((i: any) => i.id === req.params.id && !i.deleted_at)
    if (!inv) return res.status(404).json({ error: 'Factura no encontrada' })
    if (!req.body.company) return res.status(400).json({ error: 'company es requerido' })

    const existing = db.invoice_factoring.find((f: any) => f.invoice_id === inv.id)
    const record = {
      id: existing?.id ?? uid(),
      invoice_id: inv.id,
      type: req.body.type || 'factoring',
      company: req.body.company,
      ceded_at: req.body.ceded_at || new Date().toISOString().slice(0, 10),
      advance_amount: Number(req.body.advance_amount) || 0,
      rate_pct: req.body.rate_pct ?? null,
      cost_amount: Number(req.body.cost_amount) || 0,
      expected_settle_at: req.body.expected_settle_at || null,
      settled_at: req.body.settled_at || null,
      status: req.body.status || 'cedida',
      observations: req.body.observations || null,
      created_at: existing?.created_at ?? now(),
      updated_at: now(),
      created_by: existing?.created_by ?? req.user.id,
    }
    if (existing) Object.assign(existing, record)
    else db.invoice_factoring.push(record)

    inv.is_factored = true
    inv.updated_at = now()
    saveDB(db)
    res.json(existing ?? record)
  }
)

app.delete(
  '/api/invoices/:id/factoring',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: Request, res: Response) => {
    const idx = db.invoice_factoring.findIndex((f: any) => f.invoice_id === req.params.id)
    if (idx === -1) return res.status(404).json({ error: 'Factoring no encontrado' })
    db.invoice_factoring.splice(idx, 1)
    const inv = db.invoices.find((i: any) => i.id === req.params.id)
    if (inv) {
      inv.is_factored = false
      inv.updated_at = now()
    }
    saveDB(db)
    res.json({ message: 'Factoring eliminado' })
  }
)

// ── Estado del documento ─────────────────────────────────────────
const updateInvoiceStatus = (req: AuthReq, res: Response) => {
  const inv = db.invoices.find((i: any) => i.id === req.params.id && !i.deleted_at)
  if (!inv) return res.status(404).json({ error: 'Factura no encontrada' })
  if (req.body.status !== undefined) inv.status = req.body.status
  if (req.body.is_factored !== undefined) inv.is_factored = req.body.is_factored
  inv.updated_at = now()
  saveDB(db)
  res.json(decorateInvoice(inv))
}
app.patch(
  '/api/invoices/:id/status',
  requireAuth,
  requireRole('admin', 'manager'),
  updateInvoiceStatus
)
app.put(
  '/api/invoices/:id/status',
  requireAuth,
  requireRole('admin', 'manager'),
  updateInvoiceStatus
)

app.delete(
  '/api/invoices/:id',
  requireAuth,
  requireRole('admin'),
  (req: Request, res: Response) => {
    const inv = db.invoices.find((i: any) => i.id === req.params.id && !i.deleted_at)
    if (!inv) return res.status(404).json({ error: 'Factura no encontrada' })
    inv.deleted_at = now()
    saveDB(db)
    res.json({ message: 'Factura eliminada' })
  }
)

// ────────────────────────────────────────────────────────────
// DASHBOARD
// ────────────────────────────────────────────────────────────
app.get('/api/dashboard/kpis', requireAuth, (_req: Request, res: Response) => {
  // El pipeline de ventas es sobre cotizaciones de proyecto puntual — los
  // contratos de mantención (kind='maintenance') tienen su propio panel.
  const activeQuotes = db.quotations.filter((q: any) => !q.deleted_at && q.kind !== 'maintenance')
  const activeProjects = db.projects.filter((p: any) => !p.deleted_at)
  const activeInvoices = db.invoices.filter((i: any) => !i.deleted_at && i.status !== 'cancelled')
  const activeClients = db.clients.filter((c: any) => !c.deleted_at)

  const totalFacturado = activeInvoices.reduce((s: number, i: any) => s + (i.total_amount || 0), 0)

  const totalGasto = db.execution_costs.reduce(
    (s: number, ec: any) => s + (ec.quantity || 1) * (ec.unit_price || 0),
    0
  )

  const totalVentaCotizaciones = activeQuotes
    .filter((q: any) => ['Emitida', 'Enviada'].includes(q.status))
    .reduce((s: number, q: any) => s + (calcQuotationTotals(q.id)?.venta_neta || 0), 0)

  const margen = totalFacturado > 0 ? ((totalFacturado - totalGasto) / totalFacturado) * 100 : 0

  res.json({
    kpis: {
      clientes_activos: activeClients.length,
      cotizaciones_abiertas: activeQuotes.filter((q: any) =>
        ['Emitida', 'Enviada'].includes(q.status)
      ).length,
      proyectos_en_curso: activeProjects.filter((p: any) => p.status === 'in_progress').length,
      total_facturado: Math.round(totalFacturado),
      total_gasto_obra: Math.round(totalGasto),
      margen_bruto_pct: Math.round(margen * 100) / 100,
      pipeline_cotizaciones: Math.round(totalVentaCotizaciones),
    },
    timestamp: now(),
  })
})

// ────────────────────────────────────────────────────────────
// SYNC (bidireccional frontend ↔ backend)
// ────────────────────────────────────────────────────────────
app.get('/api/sync/events', requireAuth, (req: Request, res: Response) => {
  const since = Number(req.query.since) || 0
  const events = db.sync_events.filter((e: any) => e.id > since)
  res.json({ events, last_seq: events.length > 0 ? events[events.length - 1].id : since })
})

app.post('/api/sync/events', requireAuth, (req: Request, res: Response) => {
  const events: any[] = Array.isArray(req.body.events) ? req.body.events : [req.body]
  const results: any[] = []
  let lastId = db.sync_events.length

  events.forEach((evt: any) => {
    lastId++
    const stored = {
      id: lastId,
      client_uid: evt.client_uid || 'unknown',
      entity_type: evt.entity_type,
      entity_id: evt.entity_id,
      action: evt.action,
      payload: evt.payload,
      server_seq: lastId,
      applied_at: now(),
      conflict: false,
      created_at: now(),
    }
    db.sync_events.push(stored)
    results.push({ id: stored.id, server_seq: lastId })
  })

  saveDB(db)
  res.json({ applied: results })
})

// ────────────────────────────────────────────────────────────
// 404 y Error handler
// ────────────────────────────────────────────────────────────
app.use((req: Request, res: Response) => {
  res.status(404).json({ error: 'Endpoint no encontrado', path: req.path })
})

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('❌', err.message)
  res.status(500).json({ error: 'Error interno del servidor', message: err.message })
})

// ── Arrancar ──────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log('')
  console.log('╔══════════════════════════════════════════════╗')
  console.log('║     MAESTRO COMERCIAL — Backend v2.0         ║')
  console.log('╠══════════════════════════════════════════════╣')
  console.log(`║  Puerto : ${PORT}`)
  console.log(`║  Modo   : JSON Dev (db.json)`)
  console.log('╠══════════════════════════════════════════════╣')
  console.log('║  Endpoints disponibles:')
  console.log('║  POST /api/auth/login')
  console.log('║  GET  /api/config')
  console.log('║  GET  /api/catalog')
  console.log('║  GET  /api/clients')
  console.log('║  GET  /api/quotations')
  console.log('║  GET  /api/projects')
  console.log('║  GET  /api/invoices (+ /summary, /:id, pagos, factoring)')
  console.log('║  GET  /api/dashboard/kpis')
  console.log('║  GET  /api/sync/events')
  console.log('╠══════════════════════════════════════════════╣')
  console.log('║  Usuarios (backend/db.json, solo local):')
  console.log('║  dev-admin@example.test   / devpass123 (admin)')
  console.log('║  dev-manager@example.test / devpass123 (manager)')
  console.log('╚══════════════════════════════════════════════╝')
  console.log('')
})

export default app
