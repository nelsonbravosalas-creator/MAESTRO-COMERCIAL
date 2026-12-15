import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import { useUiActions } from '../stores/uiActionsStore'
import '../styles/Quotations.css'
import {
  useMaestro,
  useActiveQuotation,
  calcCat,
  calcTotals,
  fmtCLP,
  fmtDecimal,
  generateVersionCorrelative,
} from '../stores/maestro-store'
import type {
  CategoryId,
  QuoteStatus,
  OperState,
  CatalogItemUI,
  QuotationActivity,
  MasterClient,
  MasterQuotation,
} from '../types'
import { primaryContact, quotationContact } from '../utils/contacts'
import { CatalogAutocomplete } from '../components/CatalogAutocomplete'
import { VersionReasonModal } from '../components/VersionReasonModal'
import { usePermissions } from '../hooks/usePermissions'
import { ApiError, api } from '../api/api'
import { getErrorMessage } from '../utils/apiError'
// docx/html2canvas/jsPDF son pesados y solo hacen falta al exportar: se cargan
// bajo demanda en cada handler (fase F7), no junto con el resto de la pantalla.
import { buildQuotationValuationRows } from '../utils/quotationRows'
import { useCityDistances } from '../hooks/useCityDistances'
import { confirmDialog, showToast } from '../stores/uiStore'
import { getCurrencyInfo, convertAmount, formatCurrency } from '../utils/currencyHelper'

// ── Helpers ───────────────────────────────────────────────────────────────────

// Explica por qué falló saveActive() en vez de dejar que el botón muestre
// solo "offline"/"solo local" sin motivo. Compartido por los 4 botones de
// guardar de este archivo (header, Base, Costeo, Cotización) para que todos
// avisen lo mismo: conflicto de versión (409, ofrece recargar) o cualquier
// otro error (red, validación, sesión) con su mensaje real.
export async function reportSaveError(err: unknown, reloadActive: () => Promise<void>) {
  if (err instanceof ApiError && err.status === 409) {
    const shouldReload = await confirmDialog(
      `${err.message}\n\n¿Recargar la versión del servidor? Perderás tus cambios locales no guardados.`,
      { confirmLabel: 'Recargar', danger: true }
    )
    if (shouldReload) await reloadActive().catch(() => {})
    return
  }
  if (err instanceof ApiError && err.status === 400) {
    const details = (err.data as any)?.details as
      Array<{ path: string; message: string }> | undefined
    const extra = details?.length
      ? '\n\nCampos inválidos:\n' +
        details.map(d => `• ${d.path || 'body'}: ${d.message}`).join('\n')
      : ''
    showToast(err.message + extra, 'error')
    return
  }
  showToast(
    err instanceof Error ? err.message : 'No se pudo guardar la cotización. Verifica tu conexión.',
    'error'
  )
}

export const LOCKED_STATUSES: QuoteStatus[] = ['Adjudicada', 'Perdida', 'Anulada', 'Cerrada']

export const STATUS_META: Record<QuoteStatus, { label: string; cls: string }> = {
  Borrador: { label: 'Borrador', cls: 'st-borrador' },
  Emitida: { label: 'Emitida', cls: 'st-emitida' },
  Enviada: { label: 'Enviada', cls: 'st-enviada' },
  Adjudicada: { label: 'Adjudicada', cls: 'st-adjudicada' },
  Perdida: { label: 'Perdida', cls: 'st-perdida' },
  Anulada: { label: 'Anulada', cls: 'st-anulada' },
  Cerrada: { label: 'Cerrada', cls: 'st-cerrada' },
}

export const OP_STATES: OperState[] = ['Pendiente de ejecución', 'En ejecución', 'Terminada']

export const fmtDate = (d: string) =>
  new Date(d + 'T12:00:00').toLocaleDateString('es-CL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
const IMPORT_CATEGORY_IDS: CategoryId[] = ['mo', 'log', 'mat', 'rep', 'ins', 'mec', 'ele', 'cu']

type ImportPreview = {
  fileName: string
  payload: any
  counts: Record<CategoryId, number>
  totalCosto: number
  totalVenta: number
}

const buildImportPreview = (payload: any, fileName: string): ImportPreview => {
  const counts: Record<CategoryId, number> = {
    mo: 0,
    log: 0,
    mat: 0,
    rep: 0,
    ins: 0,
    mec: 0,
    ele: 0,
    cu: 0,
  }
  const margins = new Map<string, number>()
  for (const category of payload?.categorias ?? []) {
    margins.set(category.category_id, Number(category.margin_pct) || 30)
  }

  let totalCosto = 0
  let totalVenta = 0
  for (const line of payload?.lineas ?? []) {
    const categoryId = line?.category_id as CategoryId
    if (IMPORT_CATEGORY_IDS.includes(categoryId)) counts[categoryId] += 1
    const costo =
      (Number(line?.cantidad) || 0) *
      Math.max(1, Number(line?.dias) || 1) *
      (Number(line?.precio_unitario) || 0)
    const margin = Math.max(0, Math.min(99.9, margins.get(categoryId) ?? 30))
    totalCosto += costo
    totalVenta += margin >= 99.9 ? costo : costo / (1 - margin / 100)
  }

  return { fileName, payload, counts, totalCosto, totalVenta }
}

// ── Modal de motivo de pérdida ────────────────────────────────────────────────

const LOSS_REASONS = [
  { value: 'precio', label: 'Precio / Tarifa' },
  { value: 'competidor', label: 'Competidor' },
  { value: 'sin_presupuesto', label: 'Sin presupuesto (cliente)' },
  { value: 'timing', label: 'Timing / Oportunidad' },
  { value: 'no_ejecutado', label: 'Proyecto no ejecutado' },
  { value: 'otro', label: 'Otro' },
]

function LossReasonModal({
  quotationId: _quotationId,
  correlative,
  onConfirm,
  onClose,
}: {
  quotationId: string
  correlative: string
  onConfirm: (data: {
    loss_reason: string
    loss_competitor: string
    loss_notes: string
  }) => Promise<void>
  onClose: () => void
}) {
  const [reason, setReason] = React.useState('')
  const [competitor, setCompetitor] = React.useState('')
  const [notes, setNotes] = React.useState('')
  const [guardando, setGuardando] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const handleConfirm = async () => {
    if (!reason) {
      setError('Selecciona un motivo de pérdida')
      return
    }
    setGuardando(true)
    setError(null)
    try {
      await onConfirm({ loss_reason: reason, loss_competitor: competitor, loss_notes: notes })
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al guardar')
      setGuardando(false)
    }
  }

  const lbl: React.CSSProperties = {
    display: 'block',
    fontSize: '0.82rem',
    fontWeight: 600,
    color: 'var(--text-secondary)',
    marginBottom: 4,
  }
  const inp: React.CSSProperties = {
    width: '100%',
    padding: '7px 10px',
    borderRadius: 6,
    border: '1px solid #cbd5e1',
    fontSize: '0.9rem',
    boxSizing: 'border-box',
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-confirm" style={{ maxWidth: 440 }} onClick={e => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 4px', color: 'var(--danger-text)' }}>Cotización perdida</h3>
        <p style={{ margin: '0 0 16px', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
          {correlative} — ¿Por qué se perdió esta cotización?
        </p>
        {error && (
          <div className="inv-alert" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        <div style={{ marginBottom: 14 }}>
          <label style={lbl}>Motivo de pérdida *</label>
          <select
            value={reason}
            onChange={e => setReason(e.target.value)}
            style={inp}
            disabled={guardando}
          >
            <option value="">— Selecciona un motivo —</option>
            {LOSS_REASONS.map(r => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>

        {reason === 'competidor' && (
          <div style={{ marginBottom: 14 }}>
            <label style={lbl}>Competidor (opcional)</label>
            <input
              type="text"
              value={competitor}
              onChange={e => setCompetitor(e.target.value)}
              style={inp}
              placeholder="Nombre del competidor"
              maxLength={200}
              disabled={guardando}
            />
          </div>
        )}

        <div style={{ marginBottom: 20 }}>
          <label style={lbl}>Observaciones (opcional)</label>
          <textarea
            value={notes}
            onChange={e => setNotes(e.target.value)}
            style={{ ...inp, minHeight: 70, resize: 'vertical', fontFamily: 'inherit' }}
            maxLength={2000}
            disabled={guardando}
          />
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button className="inv-btn" onClick={onClose} disabled={guardando}>
            Cancelar
          </button>
          <button className="inv-btn is-danger" onClick={handleConfirm} disabled={guardando}>
            {guardando ? 'Guardando…' : 'Confirmar pérdida'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Modal de OC (Orden de Compra) / aceptación del cliente ───────────────────

export function OcModal({
  quotationId,
  correlative,
  initial,
  onSaved,
  onClose,
}: {
  quotationId: string
  correlative: string
  initial: {
    oc_number: string | null
    oc_date: string | null
    oc_conditions: string | null
    oc_document_name: string | null
  }
  onSaved: (data: {
    oc_number: string | null
    oc_date: string | null
    oc_conditions: string | null
    oc_document_name?: string | null
  }) => void
  onClose: () => void
}) {
  const [numero, setNumero] = React.useState(initial.oc_number ?? '')
  const [fecha, setFecha] = React.useState(initial.oc_date ?? '')
  const [condiciones, setCondiciones] = React.useState(initial.oc_conditions ?? '')
  const [file, setFile] = React.useState<File | null>(null)
  const [guardando, setGuardando] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const handleConfirm = async () => {
    setGuardando(true)
    setError(null)
    try {
      const data = await api.updateQuotationOc(quotationId, {
        oc_number: numero.trim() || null,
        oc_date: fecha || null,
        oc_conditions: condiciones.trim() || null,
      })
      let oc_document_name = initial.oc_document_name
      if (file) {
        const docRes = await api.uploadQuotationOcDocument(quotationId, file)
        oc_document_name = docRes.oc_document_name
      }
      onSaved({ ...data, oc_document_name })
      onClose()
    } catch (e) {
      const apiMessage =
        e instanceof ApiError && (e.data as any)?.message ? (e.data as any).message : undefined
      setError(apiMessage || (e instanceof Error ? e.message : 'No se pudo guardar la OC'))
      setGuardando(false)
    }
  }

  const lbl: React.CSSProperties = {
    display: 'block',
    fontSize: '0.82rem',
    fontWeight: 600,
    color: 'var(--text-secondary)',
    marginBottom: 4,
  }
  const inp: React.CSSProperties = {
    width: '100%',
    padding: '7px 10px',
    borderRadius: 6,
    border: '1px solid #cbd5e1',
    fontSize: '0.9rem',
    boxSizing: 'border-box',
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-confirm" style={{ maxWidth: 460 }} onClick={e => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 4px' }}>Orden de Compra / Aceptación</h3>
        <p style={{ margin: '0 0 16px', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
          {correlative}
        </p>
        {error && (
          <div className="inv-alert" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
          <div style={{ flex: 1 }}>
            <label style={lbl}>N° de OC</label>
            <input
              type="text"
              value={numero}
              onChange={e => setNumero(e.target.value)}
              style={inp}
              placeholder="Ej: 4500123"
              maxLength={100}
              disabled={guardando}
            />
          </div>
          <div style={{ flex: 1 }}>
            <label style={lbl}>Fecha</label>
            <input
              type="date"
              value={fecha}
              onChange={e => setFecha(e.target.value)}
              style={inp}
              disabled={guardando}
            />
          </div>
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={lbl}>Condiciones (opcional)</label>
          <textarea
            value={condiciones}
            onChange={e => setCondiciones(e.target.value)}
            style={{ ...inp, minHeight: 70, resize: 'vertical', fontFamily: 'inherit' }}
            maxLength={5000}
            disabled={guardando}
          />
        </div>

        <div style={{ marginBottom: 20 }}>
          <label style={lbl}>Documento (opcional)</label>
          <input
            type="file"
            accept="application/pdf,image/*"
            onChange={e => setFile(e.target.files?.[0] ?? null)}
            disabled={guardando}
          />
          {initial.oc_document_name && !file && (
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 4 }}>
              Ya adjunto: {initial.oc_document_name}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button className="inv-btn" onClick={onClose} disabled={guardando}>
            Cancelar
          </button>
          <button className="inv-btn is-primary" onClick={handleConfirm} disabled={guardando}>
            {guardando ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Panel de actividad ────────────────────────────────────────────────────────

const ACTIVITY_ICONS: Record<string, string> = {
  llamada: '📞',
  reunion: '🤝',
  correo: '✉️',
  nota_interna: '📝',
  otro: '💬',
}

function ActivityPanel({ quotationId }: { quotationId: string }) {
  const [activities, setActivities] = React.useState<QuotationActivity[]>([])
  const [type, setType] = React.useState('nota_interna')
  const [content, setContent] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    api
      .getActivities(quotationId)
      .then(d => setActivities(d.activities))
      .catch(() => {})
  }, [quotationId])

  const handleAdd = async () => {
    if (!content.trim()) return
    setSaving(true)
    setError(null)
    try {
      const act = await api.createActivity(quotationId, { activity_type: type, content })
      setActivities(prev => [act, ...prev])
      setContent('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al guardar')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ padding: '16px 0' }}>
      <h4
        style={{
          margin: '0 0 12px',
          fontSize: '0.85rem',
          color: 'var(--text-secondary)',
          fontWeight: 700,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
        }}
      >
        Actividad
      </h4>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <select
          value={type}
          onChange={e => setType(e.target.value)}
          style={{
            padding: '6px 8px',
            borderRadius: 6,
            border: '1px solid #cbd5e1',
            fontSize: '0.82rem',
          }}
        >
          <option value="nota_interna">📝 Nota</option>
          <option value="llamada">📞 Llamada</option>
          <option value="reunion">🤝 Reunión</option>
          <option value="correo">✉️ Correo</option>
          <option value="otro">💬 Otro</option>
        </select>
        <input
          value={content}
          onChange={e => setContent(e.target.value)}
          placeholder="Registra una actividad o nota..."
          style={{
            flex: 1,
            padding: '6px 10px',
            borderRadius: 6,
            border: '1px solid #cbd5e1',
            fontSize: '0.85rem',
          }}
          onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleAdd()}
          maxLength={5000}
          disabled={saving}
        />
        <button
          className="inv-btn is-primary"
          onClick={handleAdd}
          disabled={saving || !content.trim()}
        >
          {saving ? '…' : 'Agregar'}
        </button>
      </div>
      {error && (
        <div className="inv-alert" style={{ marginBottom: 8 }}>
          {error}
        </div>
      )}
      <div
        style={{
          maxHeight: 240,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        {activities.length === 0 ? (
          <p
            style={{
              color: 'var(--text-muted)',
              fontSize: '0.82rem',
              textAlign: 'center',
              padding: '12px 0',
            }}
          >
            Sin actividad registrada
          </p>
        ) : (
          activities.map(act => (
            <div
              key={act.id}
              style={{
                display: 'flex',
                gap: 8,
                padding: '8px 10px',
                background: 'var(--surface-muted)',
                borderRadius: 6,
                fontSize: '0.82rem',
              }}
            >
              <span style={{ fontSize: '1rem' }}>{ACTIVITY_ICONS[act.activity_type] ?? '💬'}</span>
              <div style={{ flex: 1 }}>
                <span style={{ color: 'var(--text)' }}>{act.content}</span>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: 2 }}>
                  {new Date(act.created_at).toLocaleString('es-CL', {
                    day: '2-digit',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

// ── Modal de configuración de facturación ────────────────────────────────────

function BillingConfigModal({
  onConfirm,
  onClose,
}: {
  quotationId: string
  onConfirm: (count: 1 | 2) => Promise<void>
  onClose: () => void
}) {
  const [count, setCount] = React.useState<1 | 2>(1)
  const [guardando, setGuardando] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const handleConfirm = async () => {
    setGuardando(true)
    setError(null)
    try {
      await onConfirm(count)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la configuración')
      setGuardando(false)
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-confirm" onClick={e => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 8px' }}>Configurar facturación</h3>
        <p style={{ margin: '0 0 16px', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
          ¿Cuántas facturas se emitirán para esta cotización?
        </p>
        {error && (
          <div className="inv-alert" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 10, marginBottom: 20 }}>
          {([1, 2] as const).map(n => (
            <button
              key={n}
              className={`inv-btn${count === n ? ' is-primary' : ''}`}
              style={{ flex: 1, padding: '10px 0', fontSize: '1rem' }}
              onClick={() => setCount(n)}
            >
              {n} factura{n > 1 ? 's' : ''}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button className="inv-btn" onClick={onClose} disabled={guardando}>
            Cancelar
          </button>
          <button className="inv-btn is-primary" onClick={handleConfirm} disabled={guardando}>
            {guardando ? 'Guardando…' : 'Confirmar'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Master List ────────────────────────────────────────────────────────────────

function QuotationsList({
  onEdit,
  onNavigateToMaintenance,
  onNavigateToInvoices,
}: {
  onEdit: () => void
  onNavigateToMaintenance?: () => void
  onNavigateToInvoices?: (quotationId: string) => void
}) {
  const {
    quotations: allQuotations,
    newDraft,
    loadQuote,
    duplicateQuote,
    createVersion,
    deleteQuote,
    importQuotation,
    setStatus,
    setOperState,
    applyInvoiceCreated,
    applyOcUpdate,
    activeId,
  } = useMaestro()
  // Los contratos de mantención viven en su propia sección ("Mantenciones"),
  // no en este listado de cotizaciones de proyecto.
  const quotations = useMemo(
    () => allQuotations.filter(q => q.kind !== 'maintenance'),
    [allQuotations]
  )
  const { canDeleteQuotation, canChangeQuotationStatus, canCreateInvoice, role } = usePermissions()
  const [search, setSearch] = useState('')
  const [filterStatus, setFilterStatus] = useState<string>('all')
  const [confirm, setConfirm] = useState<string | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importResult, setImportResult] = useState<any | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [billingModal, setBillingModal] = useState<string | null>(null)
  const [lossModal, setLossModal] = useState<string | null>(null)
  const [versionModal, setVersionModal] = useState<string | null>(null)
  const [ocModal, setOcModal] = useState<string | null>(null)
  const [generatingIds, setGeneratingIds] = useState<Set<string>>(new Set())

  // Saldo neto con IVA que le queda por facturar a la cotización. Usa los
  // mismos campos que ya valida el backend (invoices.ts POST /) para que el
  // botón y el servidor cuenten la misma historia.
  const remainingBalance = (q: (typeof quotations)[0]) =>
    Math.max(0, (q.total_con_iva || 0) - (q.invoiced_total || 0))

  const handleGenerateInvoice = async (q: (typeof quotations)[0]) => {
    const remaining = remainingBalance(q)
    if (remaining <= 0.01) {
      onNavigateToInvoices?.(q.id)
      return
    }
    setGeneratingIds(prev => new Set(prev).add(q.id))
    try {
      const remainingNeto = remaining / (1 + (q.iva || 19) / 100)
      const invoice = await api.createInvoice({
        quotation_id: q.id,
        client_id: q.client_id,
        date: new Date().toISOString().slice(0, 10),
        payment_term: 'dias_30',
        doc_type: 'factura_afecta',
        items: [
          {
            description: `Cotización ${q.correlative}`,
            quantity: 1,
            unit_price: remainingNeto,
          },
        ],
      })
      applyInvoiceCreated(q.id, Number(invoice.total_amount) || 0)
      onNavigateToInvoices?.(q.id)
    } catch (err) {
      const message =
        err instanceof ApiError && (err.data as any)?.message
          ? (err.data as any).message
          : err instanceof Error
            ? err.message
            : 'No se pudo generar la factura'
      showToast(message, 'error')
    } finally {
      setGeneratingIds(prev => {
        const next = new Set(prev)
        next.delete(q.id)
        return next
      })
    }
  }

  const handleStatusChange = (qid: string, newStatus: QuoteStatus) => {
    if (newStatus === 'Perdida') {
      // No cambia estado aún — espera el modal
      setLossModal(qid)
      return
    }
    setStatus(qid, newStatus)
    if (newStatus === 'Adjudicada') {
      setBillingModal(qid)
    }
  }

  const elaboratedBy = useMemo(() => {
    try {
      const user = localStorage.getItem('user')
      return user ? JSON.parse(user)?.name || '—' : '—'
    } catch {
      return '—'
    }
  }, [])

  const filtered = useMemo(() => {
    const q = search.toLowerCase()
    return quotations
      .filter(x => {
        if (filterStatus !== 'all' && x.status !== filterStatus) return false
        if (!q) return true
        return (
          x.correlative.toLowerCase().includes(q) ||
          x.client_name.toLowerCase().includes(q) ||
          x.ref?.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => b.correlative.localeCompare(a.correlative))
  }, [quotations, search, filterStatus])

  const handleNew = () => {
    newDraft('project')
    onEdit()
  }
  const handleEdit = (id: string) => {
    loadQuote(id)
    onEdit()
  }

  // duplicateQuote/createVersion ya no crean una copia local "zombie" si el
  // backend rechaza el correlativo — si fallan, no hay nada que editar.
  const handleDuplicate = async (id: string) => {
    try {
      await duplicateQuote(id)
      onEdit()
    } catch (err) {
      showToast(getErrorMessage(err, 'No se pudo duplicar la cotización'), 'error')
    }
  }

  // El motivo de la versión es obligatorio: se pide en un modal antes de crearla.
  const handleNewVersion = (id: string) => setVersionModal(id)

  const handleDelete = (id: string) => {
    deleteQuote(id)
    setConfirm(null)
  }

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(quotations, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `maestro-cotizaciones-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
  }

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    setImportResult(null)
    setImportError(null)
    try {
      const payload = JSON.parse(await file.text())
      setImportPreview(buildImportPreview(payload, file.name))
    } catch {
      setImportPreview(null)
      setImportError('JSON invalido. Revisa el archivo y vuelve a intentarlo.')
    }
  }

  const handleConfirmImport = async () => {
    if (!importPreview) return
    setImporting(true)
    setImportError(null)
    try {
      const result = await importQuotation(importPreview.payload)
      setImportResult(result)
      setImportPreview(null)
    } catch (err) {
      setImportError(getErrorMessage(err, 'No se pudo importar la cotizacion'))
    } finally {
      setImporting(false)
    }
  }

  const handleViewImported = () => {
    const id = importResult?.quotation?.id
    if (id) loadQuote(id)
    setImportResult(null)
    onEdit()
  }

  return (
    <div className="q-list">
      {/* Toolbar */}
      <div className="q-list-toolbar">
        <div className="q-toolbar-left">
          <h2 className="q-title">Cotizaciones</h2>
          <span className="q-count">
            {filtered.length} / {quotations.length}
          </span>
        </div>
        <div className="q-toolbar-right">
          <input
            className="q-search"
            placeholder="Buscar correlativo, cliente, referencia…"
            aria-label="Buscar cotizaciones"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          <select
            className="q-filter"
            aria-label="Filtrar por estado"
            value={filterStatus}
            onChange={e => setFilterStatus(e.target.value)}
          >
            <option value="all">Todos los estados</option>
            {Object.keys(STATUS_META).map(s => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <button className="btn-outline-sm" onClick={handleExport} title="Exportar JSON">
            ↓ Export
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            aria-label="Importar cotización desde JSON"
            onChange={handleImportFile}
          />
          <button className="btn-outline-sm" onClick={() => importInputRef.current?.click()}>
            Importar cotizacion
          </button>
          {onNavigateToMaintenance && (
            <button
              className="btn-outline-sm"
              onClick={onNavigateToMaintenance}
              title="Ir a Mantenciones"
            >
              + Cotizar Mantención
            </button>
          )}
          <button className="btn-primary-sm" onClick={handleNew}>
            + Nueva
          </button>
        </div>
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <div className="q-empty">
          <p>No hay cotizaciones{search ? ' que coincidan con la búsqueda' : ''}.</p>
          <button className="btn-primary-sm" onClick={handleNew}>
            Crear primera cotización
          </button>
        </div>
      ) : (
        <div className="q-table-wrap">
          <table className="q-table">
            <thead>
              <tr>
                <th>Correlativo</th>
                <th>Cliente</th>
                <th>Referencia</th>
                <th>Elaborada por</th>
                <th>Fecha</th>
                <th>Estado</th>
                <th>Op. Estado</th>
                <th className="text-right">Neto CLP</th>
                <th className="text-center">OC</th>
                <th className="text-center">Factura</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(q => {
                const totals = calcTotals(q)
                const venta = totals.venta > 0 ? totals.venta : (q.total ?? 0)
                return (
                  <tr key={q.id} className={q.id === activeId ? 'q-row-active' : ''}>
                    <td>
                      <span className="q-correlative">{q.correlative}</span>
                    </td>
                    <td>
                      <span className="q-client-name">
                        {q.client_name || <em className="q-empty-cell">Sin cliente</em>}
                      </span>
                    </td>
                    <td>
                      <span className="q-ref">{q.ref || '—'}</span>
                    </td>
                    <td>
                      <span className="q-elaborated-by">{elaboratedBy}</span>
                    </td>
                    <td className="q-date">
                      {fmtDate(q.date)}
                      {q.status === 'Enviada' && q.follow_up_date && (
                        <div
                          style={{
                            fontSize: '0.7rem',
                            marginTop: 2,
                            color:
                              new Date(q.follow_up_date) <= new Date()
                                ? 'var(--danger-text)'
                                : 'var(--warning-text)',
                          }}
                        >
                          📅 {fmtDate(q.follow_up_date)}
                        </div>
                      )}
                      {q.status === 'Enviada' &&
                        !q.follow_up_date &&
                        q.valid_until &&
                        (() => {
                          const diff = Math.ceil(
                            (new Date(q.valid_until).getTime() - Date.now()) / 86400000
                          )
                          if (diff <= 7)
                            return (
                              <div
                                style={{
                                  fontSize: '0.7rem',
                                  color: diff <= 3 ? 'var(--danger-text)' : 'var(--warning-text)',
                                  marginTop: 2,
                                }}
                              >
                                ⚠ Vence en {diff}d
                              </div>
                            )
                          return null
                        })()}
                    </td>
                    <td>
                      <select
                        className={`q-status-sel ${STATUS_META[q.status].cls}`}
                        value={q.status}
                        onChange={e => handleStatusChange(q.id, e.target.value as QuoteStatus)}
                        onClick={e => e.stopPropagation()}
                        disabled={!canChangeQuotationStatus}
                        title={
                          canChangeQuotationStatus ? undefined : 'Tu rol no puede cambiar el estado'
                        }
                      >
                        {Object.keys(STATUS_META).map(s => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                      {(q.status as string) === 'En revisión' && (
                        <div
                          style={{
                            fontSize: '0.7rem',
                            marginTop: 2,
                            color: 'var(--warning-text)',
                            fontWeight: 600,
                          }}
                        >
                          ⏳ Pendiente aprobación
                        </div>
                      )}
                    </td>
                    <td>
                      <select
                        className="q-opstate-sel"
                        value={q.operState ?? ''}
                        onChange={e => setOperState(q.id, e.target.value as OperState)}
                        onClick={e => e.stopPropagation()}
                      >
                        {OP_STATES.map(s => (
                          <option key={s} value={s}>
                            {s.trim() || '—'}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="text-right q-total">{fmtCLP.format(venta)}</td>
                    <td className="text-center">
                      {(q.status === 'Adjudicada' || q.status === 'Cerrada') &&
                        canChangeQuotationStatus && (
                          <button
                            className={`btn-invoice ${q.oc_number ? 'is-oc-complete' : 'is-oc-missing'}`}
                            title={q.oc_number ? `OC ${q.oc_number}` : 'Falta registrar OC'}
                            onClick={() => setOcModal(q.id)}
                          >
                            📋
                          </button>
                        )}
                    </td>
                    <td className="text-center">
                      {(q.status === 'Adjudicada' || q.status === 'Cerrada') &&
                        canCreateInvoice &&
                        (() => {
                          const remaining = remainingBalance(q)
                          const generating = generatingIds.has(q.id)
                          const title = generating
                            ? 'Generando factura…'
                            : remaining > 0.01
                              ? `Generar factura (saldo ${fmtCLP.format(remaining)})`
                              : `Ver facturas (${q.invoice_count} emitida${q.invoice_count > 1 ? 's' : ''})`
                          return (
                            <button
                              className="btn-invoice"
                              title={title}
                              disabled={generating}
                              onClick={() => handleGenerateInvoice(q)}
                            >
                              🧾
                              {q.invoice_count > 0 && (
                                <span className="invoice-badge">{q.invoice_count}</span>
                              )}
                            </button>
                          )
                        })()}
                    </td>
                    <td>
                      <div className="q-row-actions">
                        {LOCKED_STATUSES.includes(q.status) && role !== 'admin' ? (
                          <button
                            className="btn-icon"
                            title="Ver (solo lectura)"
                            onClick={() => handleEdit(q.id)}
                          >
                            👁
                          </button>
                        ) : (
                          <>
                            {(q.status as string) === 'En revisión' && canChangeQuotationStatus && (
                              <button
                                className="btn-icon"
                                title="Aprobar cotización"
                                style={{ color: 'var(--success-text)' }}
                                onClick={() =>
                                  api
                                    .approveQuotation(q.id)
                                    .then(() => setStatus(q.id, 'Emitida'))
                                    .catch(() => {})
                                }
                              >
                                ✓
                              </button>
                            )}
                            <button
                              className="btn-icon"
                              title="Editar"
                              onClick={() => handleEdit(q.id)}
                            >
                              ✎
                            </button>
                            <button
                              className="btn-icon"
                              title="Duplicar"
                              onClick={() => handleDuplicate(q.id)}
                            >
                              ⧉
                            </button>
                            <button
                              className="btn-icon btn-icon-version"
                              title="Nueva versión (mismo N°, para reestudiar margen)"
                              onClick={() => handleNewVersion(q.id)}
                            >
                              V+
                            </button>
                            {canDeleteQuotation && (
                              <button
                                className="btn-icon btn-danger"
                                title="Eliminar"
                                onClick={() => setConfirm(q.id)}
                              >
                                ✕
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {(importPreview || (importError && !importResult)) && (
        <div
          className="modal-overlay"
          onClick={() => {
            if (!importing) {
              setImportPreview(null)
              setImportError(null)
            }
          }}
        >
          <div className="modal-confirm import-modal" onClick={e => e.stopPropagation()}>
            <h3>{importPreview ? 'Previsualizar importacion' : 'No se pudo leer el archivo'}</h3>
            {importPreview ? (
              <>
                <div className="import-summary">
                  <div>
                    <strong>Archivo</strong>
                    <span>{importPreview.fileName}</span>
                  </div>
                  <div>
                    <strong>Correlativo</strong>
                    <span>{importPreview.payload?.correlative || '-'}</span>
                  </div>
                  <div>
                    <strong>Cliente</strong>
                    <span>{importPreview.payload?.cliente?.nombre || '-'}</span>
                  </div>
                  <div>
                    <strong>Usuario final</strong>
                    <span>{importPreview.payload?.enduser || '-'}</span>
                  </div>
                  <div>
                    <strong>Referencia</strong>
                    <span>{importPreview.payload?.ref || '-'}</span>
                  </div>
                  <div>
                    <strong>Costo neto estimado</strong>
                    <span>{fmtCLP.format(importPreview.totalCosto)}</span>
                  </div>
                  <div>
                    <strong>Venta neta estimada</strong>
                    <span>{fmtCLP.format(importPreview.totalVenta)}</span>
                  </div>
                </div>
                <div className="import-counts">
                  {IMPORT_CATEGORY_IDS.map(cid => (
                    <span key={cid}>
                      {cid.toUpperCase()}: {importPreview.counts[cid]}
                    </span>
                  ))}
                </div>
                {importError && <p className="import-error">{importError}</p>}
                <div className="modal-confirm-actions">
                  <button
                    className="btn-primary-sm"
                    onClick={handleConfirmImport}
                    disabled={importing}
                  >
                    {importing ? 'Importando...' : 'Confirmar importacion'}
                  </button>
                  <button
                    className="btn-outline-sm"
                    onClick={() => importInputRef.current?.click()}
                    disabled={importing}
                  >
                    Seleccionar otro JSON
                  </button>
                  <button
                    className="btn-outline-sm"
                    onClick={() => {
                      setImportPreview(null)
                      setImportError(null)
                    }}
                    disabled={importing}
                  >
                    Cancelar
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="import-error">{importError}</p>
                <div className="modal-confirm-actions">
                  <button
                    className="btn-outline-sm"
                    onClick={() => importInputRef.current?.click()}
                  >
                    Seleccionar JSON
                  </button>
                  <button className="btn-outline-sm" onClick={() => setImportError(null)}>
                    Cerrar
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {importResult && (
        <div className="modal-overlay" onClick={() => setImportResult(null)}>
          <div className="modal-confirm import-modal" onClick={e => e.stopPropagation()}>
            <h3>Importacion completada</h3>
            <div className="import-summary">
              <div>
                <strong>Cliente</strong>
                <span>{importResult.reporte_importacion.cliente.accion}</span>
              </div>
              <div>
                <strong>UF usada</strong>
                <span>
                  {fmtCLP.format(importResult.reporte_importacion.uf.valor)} (
                  {importResult.reporte_importacion.uf.fuente})
                </span>
              </div>
              <div>
                <strong>Lineas</strong>
                <span>
                  {importResult.reporte_importacion.lineas_vinculadas_catalogo} /{' '}
                  {importResult.reporte_importacion.lineas_total} vinculadas
                </span>
              </div>
            </div>
            {importResult.reporte_importacion.lineas_sin_match.length > 0 && (
              <div className="import-unmatched">
                <strong>Lineas sin match</strong>
                <ul>
                  {importResult.reporte_importacion.lineas_sin_match.map(
                    (line: any, idx: number) => (
                      <li key={`${line.descripcion}-${idx}`}>
                        {line.descripcion} - {line.motivo}
                      </li>
                    )
                  )}
                </ul>
              </div>
            )}
            {importResult.reporte_importacion.advertencias.length > 0 && (
              <div className="import-unmatched">
                <strong>Advertencias</strong>
                <ul>
                  {importResult.reporte_importacion.advertencias.map(
                    (warning: string, idx: number) => (
                      <li key={idx}>{warning}</li>
                    )
                  )}
                </ul>
              </div>
            )}
            <div className="modal-confirm-actions">
              <button className="btn-primary-sm" onClick={handleViewImported}>
                Ver cotizacion
              </button>
              <button className="btn-outline-sm" onClick={() => setImportResult(null)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {versionModal &&
        (() => {
          const q = allQuotations.find(x => x.id === versionModal)
          if (!q) return null
          return (
            <VersionReasonModal
              correlative={q.correlative}
              nextCorrelative={generateVersionCorrelative(allQuotations, q.correlative)}
              onConfirm={async reason => {
                await createVersion(versionModal, reason)
                onEdit()
              }}
              onClose={() => setVersionModal(null)}
            />
          )
        })()}

      {lossModal &&
        (() => {
          const q = quotations.find(x => x.id === lossModal)
          if (!q) return null
          return (
            <LossReasonModal
              quotationId={lossModal}
              correlative={q.correlative}
              onConfirm={async data => {
                await api.updateQuotationLoss(lossModal, data)
                setStatus(lossModal, 'Perdida')
                setLossModal(null)
              }}
              onClose={() => setLossModal(null)}
            />
          )
        })()}

      {ocModal &&
        (() => {
          const q = quotations.find(x => x.id === ocModal)
          if (!q) return null
          return (
            <OcModal
              quotationId={ocModal}
              correlative={q.correlative}
              initial={{
                oc_number: q.oc_number,
                oc_date: q.oc_date,
                oc_conditions: q.oc_conditions,
                oc_document_name: q.oc_document_name,
              }}
              onSaved={data => applyOcUpdate(ocModal, data)}
              onClose={() => setOcModal(null)}
            />
          )
        })()}

      {billingModal && (
        <BillingConfigModal
          quotationId={billingModal}
          onConfirm={async count => {
            await api.updateQuotationBillingSplit(billingModal, count)
            setBillingModal(null)
          }}
          onClose={() => setBillingModal(null)}
        />
      )}

      {/* Delete confirm modal */}
      {confirm && (
        <div className="modal-overlay" onClick={() => setConfirm(null)}>
          <div className="modal-confirm" onClick={e => e.stopPropagation()}>
            <h3>¿Eliminar cotización?</h3>
            <p>Esta acción no se puede deshacer.</p>
            <div className="modal-confirm-actions">
              <button className="btn-danger-sm" onClick={() => handleDelete(confirm)}>
                Eliminar
              </button>
              <button className="btn-outline-sm" onClick={() => setConfirm(null)}>
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Tab Base ──────────────────────────────────────────────────────────────────

// Selector de contacto de la cotización: lista desplegable con los contactos
// del cliente. Guarda `contact_id` (lo único que persiste el backend) y el
// nombre; cargo y correo se leen del contacto al generar el documento.
export function ContactPicker({
  q,
  client,
  patch,
}: {
  q: MasterQuotation
  client: MasterClient | undefined
  patch: (fields: Partial<MasterQuotation>) => void
}) {
  const contacts = client?.contacts ?? []
  const selected = contacts.find(c => c.id === q.contact_id)
  // Cotización antigua: tiene el nombre en texto pero no el id del contacto.
  const legacyName = !selected && q.contact ? q.contact : ''

  return (
    <>
      <div className="base-row">
        <label>Contacto</label>
        <select
          value={selected?.id ?? ''}
          className="base-input"
          disabled={!client}
          onChange={e => {
            const ct = contacts.find(c => c.id === e.target.value)
            patch({ contact_id: ct?.id ?? null, contact: ct?.name ?? '' })
          }}
        >
          <option value="">
            {!client
              ? '— Primero elige un cliente —'
              : contacts.length === 0
                ? '— Cliente sin contactos —'
                : legacyName
                  ? `${legacyName} (sin vincular)`
                  : '— Seleccionar contacto —'}
          </option>
          {contacts.map(c => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.cargo ? ` — ${c.cargo}` : ''}
              {c.is_primary ? ' ★' : ''}
            </option>
          ))}
        </select>
      </div>
      {client && contacts.length === 0 && (
        <div className="base-row">
          <label />
          <span className="base-hint">Agrega contactos al cliente en la sección Clientes.</span>
        </div>
      )}
      <div className="base-row">
        <label>Cargo</label>
        <span className="base-rut">{selected?.cargo || '—'}</span>
      </div>
      <div className="base-row">
        <label>Correo</label>
        <span className="base-rut">{selected?.email || '—'}</span>
      </div>
    </>
  )
}

function TabBase() {
  const { clients, patchActive, saveActive, reloadActive } = useMaestro()
  const q = useActiveQuotation()
  const [saving, setSaving] = useState(false)
  if (!q) return null

  const patch = (fields: Partial<typeof q>) => patchActive(fields)

  const handleSave = async () => {
    setSaving(true)
    try {
      await saveActive()
    } catch (err) {
      await reportSaveError(err, reloadActive)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="tab-base">
      <div className="base-grid">
        {/* Correlativo + fecha */}
        <div className="base-card">
          <div className="base-card-title">Identificación</div>
          <div className="base-row">
            <label>Correlativo</label>
            <span className="q-correlative-large">{q.correlative}</span>
          </div>
          <div className="base-row">
            <label>Fecha</label>
            <input
              type="date"
              value={q.date}
              onChange={e => patch({ date: e.target.value })}
              className="base-input"
            />
          </div>
          <div className="base-row">
            <label>Referencia obra</label>
            <input
              value={q.ref}
              onChange={e => patch({ ref: e.target.value })}
              className="base-input"
              placeholder="Ref. proyecto u obra"
            />
          </div>
          <div className="base-row">
            <label>Usuario final</label>
            <input
              value={q.enduser}
              onChange={e => patch({ enduser: e.target.value })}
              className="base-input"
              placeholder="Empresa usuaria final"
            />
          </div>
        </div>

        {/* Cliente */}
        <div className="base-card">
          <div className="base-card-title">Cliente</div>
          <div className="base-row">
            <label>Empresa</label>
            <select
              value={q.client_id}
              className="base-input"
              onChange={e => {
                const cl = clients.find(c => c.id === e.target.value)
                const ct = primaryContact(cl)
                patch({
                  client_id: e.target.value,
                  client_name: cl?.name || '',
                  contact_id: ct?.id || null,
                  contact: ct?.name || '',
                })
              }}
            >
              <option value="">— Seleccionar cliente —</option>
              {clients.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <ContactPicker q={q} client={clients.find(c => c.id === q.client_id)} patch={patch} />
          <div className="base-row">
            <label>RUT</label>
            <span className="base-rut">{clients.find(c => c.id === q.client_id)?.rut || '—'}</span>
          </div>
          <div className="base-row">
            <label>Ciudad</label>
            <span className="base-rut">{clients.find(c => c.id === q.client_id)?.city || '—'}</span>
          </div>
        </div>

        {/* Estado */}
        <div className="base-card">
          <div className="base-card-title">Estado</div>
          <div className="base-row">
            <label>Estado comercial</label>
            <select
              value={q.status}
              className={`base-input q-status-sel ${STATUS_META[q.status].cls}`}
              onChange={e => patch({ status: e.target.value as QuoteStatus })}
            >
              {Object.keys(STATUS_META).map(s => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div className="base-row">
            <label>Estado operativo</label>
            <select
              value={q.operState ?? ''}
              className="base-input"
              onChange={e => patch({ operState: e.target.value as OperState })}
            >
              {OP_STATES.map(s => (
                <option key={s} value={s}>
                  {s.trim() || '—'}
                </option>
              ))}
            </select>
          </div>
          <div className="base-row">
            <label>UF referencia</label>
            <input
              type="number"
              value={q.uf}
              onChange={e => patch({ uf: parseFloat(e.target.value) || 0 })}
              className="base-input"
            />
          </div>
          <div className="base-row">
            <label>USD referencia</label>
            <input
              type="number"
              step="0.01"
              value={q.usd ?? ''}
              onChange={e => patch({ usd: parseFloat(e.target.value) || 0 })}
              className="base-input"
            />
          </div>
          <div className="base-row currency-selector">
            <fieldset>
              <legend>Moneda de visualización</legend>
              <label>
                <input
                  type="radio"
                  name="display-currency"
                  value="CLP"
                  checked={q.display_currency === 'CLP'}
                  onChange={e =>
                    patch({ display_currency: e.target.value as 'CLP' | 'UF' | 'USD' })
                  }
                />
                CLP (Pesos)
              </label>
              <label>
                <input
                  type="radio"
                  name="display-currency"
                  value="UF"
                  checked={q.display_currency === 'UF'}
                  onChange={e =>
                    patch({ display_currency: e.target.value as 'CLP' | 'UF' | 'USD' })
                  }
                  disabled={!q.uf || q.uf === 0}
                />
                UF (Referencia: {q.uf?.toLocaleString('es-CL') || '—'})
              </label>
              <label>
                <input
                  type="radio"
                  name="display-currency"
                  value="USD"
                  checked={q.display_currency === 'USD'}
                  onChange={e =>
                    patch({ display_currency: e.target.value as 'CLP' | 'UF' | 'USD' })
                  }
                  disabled={!q.usd || q.usd === 0}
                />
                USD (Referencia: {q.usd?.toLocaleString('es-CL') || '—'})
              </label>
            </fieldset>
          </div>
          <div className="base-row">
            <label>IVA %</label>
            <input
              type="number"
              value={q.iva}
              onChange={e => patch({ iva: parseFloat(e.target.value) || 19 })}
              className="base-input"
              min="0"
              max="100"
            />
          </div>
        </div>
      </div>

      <div className="base-save-row">
        <button className="btn-save-quote" onClick={handleSave} disabled={saving}>
          {saving ? 'Guardando…' : 'Guardar encabezado'}
        </button>
      </div>
    </div>
  )
}

// ── Tab Costeo ─────────────────────────────────────────────────────────────────

export function CosteoRow({ catId }: { catId: CategoryId }) {
  const { addItem, removeItem, patchItem, setCatMargin, toggleCat, catalogs } = useMaestro()
  // Link de referencia del artículo (tienda) según la descripción del catálogo.
  const refUrl = (desc: string): string | undefined => {
    const d = desc.trim().toLowerCase()
    if (!d) return undefined
    const url = catalogs[catId]?.find(c => c.desc.trim().toLowerCase() === d)?.url
    return url && /^https?:\/\//i.test(url) ? url : undefined
  }
  const q = useActiveQuotation()
  // La tabla de distancias (~400 kB) se carga solo si esta categoría ya tiene
  // una fila de "Cálculo de Distancias" que la necesite (fase F7). El hook va
  // antes del "if (!q) return null" de abajo: los Hooks no pueden llamarse
  // condicionalmente ni después de un return temprano.
  const items = q?.items[catId] ?? []
  const hasDistCalc = items.some(item => item.desc === 'Cálculo de Distancias')
  const distMod = useCityDistances(hasDistCalc)
  if (!q) return null

  const cat = q.categories.find(c => c.id === catId)!
  const { costo, venta, beneficio } = calcCat(catId, q.categories, q.items)
  const isMO = catId === 'mo'
  const CITIES = distMod?.CITIES ?? []

  return (
    <div className="cost-accordion" style={{ '--cat-color': cat.color } as React.CSSProperties}>
      {/* Accordion header */}
      <div className="cost-acc-header" style={{ background: cat.color }}>
        <button
          className="cost-acc-collapse"
          onClick={() => toggleCat(catId, 'collapsed')}
          aria-label={cat.collapsed ? 'Expandir' : 'Colapsar'}
        >
          {cat.collapsed ? '▶' : '▼'}
        </button>
        <span className="cost-acc-label">{cat.label}</span>
        <div className="cost-acc-margin">
          <span>Margen</span>
          <input
            type="number"
            className="cost-margin-input"
            value={cat.margin}
            min={0}
            max={99}
            onChange={e => setCatMargin(catId, parseFloat(e.target.value) || 0)}
            onClick={e => e.stopPropagation()}
          />
          <span>%</span>
        </div>
        <div className="cost-acc-totals">
          <span className="cost-acc-stat">
            <em>Costo</em> {fmtCLP.format(costo)}
          </span>
          <span className="cost-acc-stat">
            <em>Venta</em> {fmtCLP.format(venta)}
          </span>
          <span className="cost-acc-stat">
            <em>Margen $</em> {fmtCLP.format(beneficio)}
          </span>
        </div>
      </div>

      {/* Accordion body */}
      {!cat.collapsed && (
        <div className="cost-acc-body">
          <table className="cost-items-table">
            <thead>
              <tr>
                <th className="col-idx">#</th>
                <th className="col-desc">Descripción</th>
                <th className="col-unit">Unidad</th>
                <th className="col-cant">Cant.</th>
                {isMO && <th className="col-days">Días</th>}
                <th className="col-price">Precio Unit. CLP</th>
                <th className="col-total">Total CLP</th>
                <th className="col-del"></th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, i) => {
                const rowTotal = item.cant * (item.days ?? 1) * item.unit
                const isDistCalc = item.desc === 'Cálculo de Distancias'
                return (
                  <tr key={item.id}>
                    <td className="col-idx">{i + 1}</td>
                    <td className="col-desc">
                      {isDistCalc ? (
                        <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                          <select
                            className="cost-item-input"
                            value={item.puntoA ?? ''}
                            onChange={e => {
                              patchItem(catId, i, 'puntoA', e.target.value)
                              const dist =
                                distMod?.getDistance(e.target.value, item.puntoB ?? '') ?? null
                              if (dist !== null) patchItem(catId, i, 'cant', String(dist))
                            }}
                            aria-label="Punto A"
                            style={{ flex: 1 }}
                            disabled={!distMod}
                          >
                            <option value="">{distMod ? 'Punto A…' : 'Cargando…'}</option>
                            {CITIES.map(c => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                          <span style={{ color: 'var(--text-muted)', fontSize: '12px' }}>→</span>
                          <select
                            className="cost-item-input"
                            value={item.puntoB ?? ''}
                            onChange={e => {
                              patchItem(catId, i, 'puntoB', e.target.value)
                              const dist =
                                distMod?.getDistance(item.puntoA ?? '', e.target.value) ?? null
                              if (dist !== null) patchItem(catId, i, 'cant', String(dist))
                            }}
                            aria-label="Punto B"
                            style={{ flex: 1 }}
                            disabled={!distMod}
                          >
                            <option value="">{distMod ? 'Punto B…' : 'Cargando…'}</option>
                            {CITIES.map(c => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <CatalogAutocomplete
                          catId={catId}
                          value={item.desc}
                          onChange={val => patchItem(catId, i, 'desc', val)}
                          onSelect={(sel: CatalogItemUI) => {
                            patchItem(catId, i, 'desc', sel.desc)
                            patchItem(catId, i, 'unidad', sel.unidad)
                            patchItem(catId, i, 'unit', sel.price)
                          }}
                        />
                      )}
                    </td>
                    <td className="col-unit">
                      <input
                        className="cost-item-input cost-item-sm"
                        value={item.unidad}
                        onChange={e => patchItem(catId, i, 'unidad', e.target.value)}
                        aria-label="Unidad"
                      />
                    </td>
                    <td className="col-cant">
                      <input
                        type="number"
                        className="cost-item-input cost-item-num"
                        value={item.cant || ''}
                        onChange={e => patchItem(catId, i, 'cant', e.target.value)}
                        min="0"
                        placeholder="0"
                      />
                    </td>
                    {isMO && (
                      <td className="col-days">
                        <input
                          type="number"
                          className="cost-item-input cost-item-num"
                          value={item.days ?? 1}
                          onChange={e => patchItem(catId, i, 'days', e.target.value)}
                          min="1"
                        />
                      </td>
                    )}
                    <td className="col-price">
                      <input
                        type="number"
                        className="cost-item-input cost-item-num"
                        value={item.unit || ''}
                        onChange={e => patchItem(catId, i, 'unit', e.target.value)}
                        min="0"
                        placeholder="0"
                      />
                    </td>
                    <td className="col-total">
                      <span className="cost-row-total">{fmtCLP.format(rowTotal)}</span>
                    </td>
                    <td className="col-del">
                      {refUrl(item.desc) && (
                        <a
                          className="btn-icon-sm btn-ref-row"
                          href={refUrl(item.desc)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Abrir link de referencia del artículo"
                          aria-label="Abrir link de referencia del artículo"
                        >
                          🔗
                        </a>
                      )}
                      <button
                        className="btn-icon-sm btn-del-row"
                        onClick={() => removeItem(catId, i)}
                        title="Eliminar fila"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <button className="btn-add-row" onClick={() => addItem(catId)}>
            + Agregar fila
          </button>
        </div>
      )}
    </div>
  )
}

export function TabCosteo() {
  const { patchActive, saveActive, reloadActive } = useMaestro()
  const q = useActiveQuotation()
  const { role } = usePermissions()
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'ok' | 'offline'>('idle')

  if (!q) return null

  const isLocked = LOCKED_STATUSES.includes(q.status) && role !== 'admin'

  const cats: CategoryId[] = ['mo', 'log', 'mat', 'rep', 'ins', 'mec', 'ele', 'cu']
  const totals = calcTotals(q)
  const ivaRate = q.iva / 100
  const conIva = totals.venta * (1 + ivaRate)
  const enUF = q.uf > 0 ? totals.venta / q.uf : 0

  const handleSave = async () => {
    setSaveState('saving')
    try {
      await saveActive()
      setSaveState('ok')
    } catch (err) {
      await reportSaveError(err, reloadActive)
      setSaveState('offline')
    } finally {
      setTimeout(() => setSaveState('idle'), 3000)
    }
  }

  const saveLabel =
    saveState === 'saving'
      ? 'Guardando…'
      : saveState === 'ok'
        ? '✓ Guardado'
        : saveState === 'offline'
          ? '⚠ Solo local'
          : 'Guardar'

  return (
    <div className="tab-costeo">
      {isLocked && (
        <div className="locked-banner">
          ⚠ Esta cotización está <strong>{q.status}</strong> y no puede ser modificada.
        </div>
      )}
      {/* Config strip */}
      <div className="costeo-config">
        <div className="costeo-config-field">
          <label>UF Referencia</label>
          <div className="costeo-config-input-wrap">
            <span className="config-prefix">$</span>
            <input
              type="number"
              value={q.uf}
              onChange={e => patchActive({ uf: parseFloat(e.target.value) || 0 })}
              className="costeo-config-input"
            />
          </div>
        </div>
        <div className="costeo-config-field">
          <label>IVA</label>
          <div className="costeo-config-input-wrap">
            <input
              type="number"
              aria-label="IVA %"
              value={q.iva}
              onChange={e => patchActive({ iva: parseFloat(e.target.value) || 19 })}
              className="costeo-config-input costeo-config-sm"
              min="0"
              max="100"
            />
            <span className="config-suffix">%</span>
          </div>
        </div>
        <div className="costeo-summary-strip">
          <div className="costeo-kpi">
            <em>Costo Total</em>
            <strong>{fmtCLP.format(totals.costo)}</strong>
          </div>
          <div className="costeo-kpi highlight">
            <em>Venta Neta</em>
            <strong>{fmtCLP.format(totals.venta)}</strong>
          </div>
          <div className="costeo-kpi">
            <em>Beneficio</em>
            <strong>{fmtCLP.format(totals.beneficio)}</strong>
          </div>
          <div className="costeo-kpi">
            <em>Con IVA</em>
            <strong>{fmtCLP.format(conIva)}</strong>
          </div>
          <div className="costeo-kpi">
            <em>En UF</em>
            <strong>{fmtDecimal.format(enUF)} UF</strong>
          </div>
        </div>
        <button
          type="button"
          className={`btn-save-quote${saveState === 'ok' ? ' btn-save-ok' : saveState === 'offline' ? ' btn-save-warn' : ''}`}
          onClick={handleSave}
          disabled={saveState === 'saving' || isLocked}
          title={isLocked ? `El estado "${q.status}" no permite modificaciones` : undefined}
        >
          {saveLabel}
        </button>
      </div>

      {/* Summary table */}
      <div className="costeo-summary-table">
        <table>
          <thead>
            <tr>
              <th>Categoría</th>
              <th className="text-right">Costo Neto</th>
              <th className="text-right">Venta Neta</th>
              <th className="text-right">Beneficio</th>
              <th className="text-right">Margen %</th>
              <th className="text-right">En UF</th>
            </tr>
          </thead>
          <tbody>
            {q.categories.map(cat => {
              const r = calcCat(cat.id, q.categories, q.items)
              return (
                <tr key={cat.id}>
                  <td>
                    <span className="cat-dot" style={{ background: cat.color }}></span>
                    {cat.label}
                  </td>
                  <td className="text-right mono">{fmtCLP.format(r.costo)}</td>
                  <td className="text-right mono">{fmtCLP.format(r.venta)}</td>
                  <td className="text-right mono">{fmtCLP.format(r.beneficio)}</td>
                  <td className="text-right mono">{fmtDecimal.format(cat.margin)}%</td>
                  <td className="text-right mono">
                    {q.uf > 0 ? fmtDecimal.format(r.venta / q.uf) : '—'} UF
                  </td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr className="summary-total-row">
              <td>TOTAL</td>
              <td className="text-right mono">{fmtCLP.format(totals.costo)}</td>
              <td className="text-right mono">{fmtCLP.format(totals.venta)}</td>
              <td className="text-right mono">{fmtCLP.format(totals.beneficio)}</td>
              <td className="text-right mono">
                {totals.venta > 0 ? fmtDecimal.format((totals.beneficio / totals.venta) * 100) : 0}%
              </td>
              <td className="text-right mono">{fmtDecimal.format(enUF)} UF</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Category accordions */}
      <div className="cost-accordions">
        {cats.map(c => (
          <CosteoRow key={c} catId={c} />
        ))}
      </div>
    </div>
  )
}

// ── Tab Cotización (Document) ──────────────────────────────────────────────────

export function AutoTextarea({
  value,
  onChange,
  ariaLabel,
}: {
  value: string
  onChange: (v: string) => void
  ariaLabel: string
}) {
  const ref = useRef<HTMLTextAreaElement>(null)

  const resize = useCallback(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [])

  useEffect(() => {
    resize()
  }, [value, resize])

  return (
    <textarea
      ref={ref}
      className="doc-list-textarea"
      aria-label={ariaLabel}
      value={value}
      rows={1}
      onChange={e => onChange(e.target.value)}
      onInput={resize}
    />
  )
}

export function EditableList({
  items,
  listKey,
}: {
  items: string[]
  listKey: 'scope' | 'exclusions' | 'commercial'
}) {
  const { addListItem, insertListItemAfter, removeListItem, patchListItem } = useMaestro()
  return (
    <ol className="doc-list">
      {items.map((item, i) => (
        <li key={i} className="doc-list-item">
          <span className="doc-list-num">{i + 1}.</span>
          <AutoTextarea
            ariaLabel={`Ítem ${i + 1}`}
            value={item}
            onChange={v => patchListItem(listKey, i, v)}
          />
          <button
            type="button"
            className="btn-icon-sm btn-insert-row no-print"
            title={`Insertar linea despues del item ${i + 1}`}
            aria-label={`Insertar linea despues del item ${i + 1}`}
            onClick={() => insertListItemAfter(listKey, i)}
          >
            {'\u21B5'}
          </button>
          <button
            type="button"
            className="btn-icon-sm btn-del-row"
            onClick={() => removeListItem(listKey, i)}
          >
            ✕
          </button>
        </li>
      ))}
      <li className="doc-list-add">
        <button type="button" className="btn-add-list" onClick={() => addListItem(listKey)}>
          + Agregar ítem
        </button>
      </li>
    </ol>
  )
}

export const fmtDateLong = (d: string) =>
  new Date(d + 'T12:00:00').toLocaleDateString('es-CL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

function TabCotizacion() {
  const q = useActiveQuotation()
  const { clients, saveActive, reloadActive } = useMaestro()
  const { role } = usePermissions()
  const [expandedCats, setExpandedCats] = useState<Set<string>>(new Set())
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const [loadingDocx, setLoadingDocx] = useState(false)
  const [loadingPdf, setLoadingPdf] = useState(false)
  const docRef = useRef<HTMLDivElement>(null)
  const pdfPedido = useUiActions(
    s => s.intent?.pdf && s.intent.id === useMaestro.getState().activeId
  )
  const hasItems = useMaestro(s => {
    const current = s.quotations.find(x => x.id === s.activeId)
    return !!current && Object.values(current.items).some(list => list.length > 0)
  })

  // Espera a que lleguen las líneas antes de armar el PDF pedido por el asistente.
  const pdfButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!pdfPedido || !hasItems) return
    useUiActions.setState({ intent: null })
    pdfButton.current?.click()
  }, [pdfPedido, hasItems])

  const sessionUser = useMemo(() => {
    try {
      const u = localStorage.getItem('user')
      return u ? JSON.parse(u) : null
    } catch {
      return null
    }
  }, [])

  const showToast = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), 3200)
  }, [])

  if (!q) return null

  const isLocked = LOCKED_STATUSES.includes(q.status) && role !== 'admin'
  const client = clients.find(c => c.id === q.client_id)
  const contact = quotationContact(q, client)
  const totals = calcTotals(q)
  const iva = totals.venta * (q.iva / 100)
  const conIva = totals.venta + iva

  // Soporte para moneda de visualización
  const currencyInfo = getCurrencyInfo(q, q.display_currency)
  const displayVenta = convertAmount(totals.venta, currencyInfo.rate)
  const displayIva = convertAmount(iva, currencyInfo.rate)
  const displayConIva = convertAmount(conIva, currencyInfo.rate)
  const enUF = q.uf > 0 ? totals.venta / q.uf : 0

  const handleSave = async () => {
    setSaving(true)
    try {
      await saveActive()
      showToast('Cambios guardados correctamente')
    } catch (err) {
      await reportSaveError(err, reloadActive)
      showToast('No se pudo guardar en el servidor', false)
    } finally {
      setSaving(false)
    }
  }

  const handleDocx = async () => {
    setLoadingDocx(true)
    try {
      const { downloadDocx } = await import('../utils/docxExport')
      await downloadDocx({
        q,
        client,
        sessionUserName: sessionUser?.name || '\u2014',
        expandedCategoryIds: expandedCats,
      })
      showToast('Documento DOCX generado')
    } catch {
      showToast('Error al generar DOCX', false)
    } finally {
      setLoadingDocx(false)
    }
  }

  const handleHtml = async () => {
    try {
      const { downloadHtml } = await import('../utils/htmlExport')
      downloadHtml({
        q,
        client,
        sessionUserName: sessionUser?.name || '\u2014',
        expandedCategoryIds: expandedCats,
      })
      showToast('Documento HTML generado')
    } catch {
      showToast('Error al generar HTML', false)
    }
  }

  const handlePdf = async () => {
    if (!docRef.current) return
    setLoadingPdf(true)
    try {
      const { downloadPdfFromElement } = await import('../utils/pdfExport')
      await downloadPdfFromElement(docRef.current, `Cotizacion-${q.correlative}-${q.date}.pdf`)
      showToast('Documento PDF generado')
    } catch {
      showToast('Error al generar PDF', false)
    } finally {
      setLoadingPdf(false)
    }
  }

  const toggleCat = (catId: string) => {
    setExpandedCats(prev => {
      const next = new Set(prev)
      next.has(catId) ? next.delete(catId) : next.add(catId)
      return next
    })
  }

  return (
    <div className="tab-coti">
      {/* Toast notification */}
      {toast && (
        <div className={`coti-toast ${toast.ok ? 'coti-toast-ok' : 'coti-toast-err'}`}>
          <span className="coti-toast-icon">{toast.ok ? '✓' : '✕'}</span>
          {toast.msg}
        </div>
      )}

      {isLocked && (
        <div className="locked-banner no-print">
          ⚠ Esta cotización está <strong>{q.status}</strong> y no puede ser modificada.
        </div>
      )}

      {/* Action toolbar */}
      <div className="coti-toolbar no-print">
        <button
          className="btn-act btn-act-save"
          onClick={handleSave}
          disabled={saving || isLocked}
          title={isLocked ? `El estado "${q.status}" no permite modificaciones` : undefined}
        >
          {saving ? <span className="btn-spinner" /> : <span>💾</span>}
          {saving ? 'Guardando…' : 'Guardar cambios'}
        </button>
        <div className="coti-toolbar-sep" />
        <button className="btn-act btn-act-docx" onClick={handleDocx} disabled={loadingDocx}>
          {loadingDocx ? <span className="btn-spinner" /> : <span className="btn-act-icon">W</span>}
          {loadingDocx ? 'Generando…' : 'Descargar DOCX'}
        </button>
        <button className="btn-act btn-act-html" onClick={handleHtml}>
          <span className="btn-act-icon">&lt;/&gt;</span>
          Descargar HTML
        </button>
        <button
          ref={pdfButton}
          className="btn-act btn-act-print"
          onClick={handlePdf}
          disabled={loadingPdf}
        >
          <span>🖨</span>
          {loadingPdf ? 'Generando...' : 'Descargar PDF'}
        </button>
      </div>

      {/* ── Document (letter format) ── */}
      <div className="coti-doc" ref={docRef}>
        {/* Letterhead */}
        <div className="doc-letterhead">
          <div className="doc-lh-brand">
            <img src="/logo-nbyb.svg" alt="NβyB" className="doc-logo" />
          </div>
          <div className="doc-lh-docinfo">
            <div className="doc-doctype">Cotización de Servicios</div>
            <div className="doc-docnum">{q.correlative}</div>
            <div className="doc-docdate">Fecha: {fmtDateLong(q.date)}</div>
          </div>
        </div>
        <div className="doc-accent-rule" />

        {/* Client block */}
        <div className="doc-section-group">
          <div className="doc-group-title">Datos del Cliente</div>
          <table className="doc-client-table">
            <tbody>
              <tr>
                <th>Empresa</th>
                <td>{q.client_name || '—'}</td>
                <th>RUT</th> <td>{client?.rut || '—'}</td>
              </tr>
              <tr>
                <th>Contacto</th>
                <td>{contact.name || '—'}</td>
                <th>Cargo</th> <td>{contact.cargo || '—'}</td>
              </tr>
              <tr>
                <th>Correo</th>
                <td colSpan={3}>{contact.email || '—'}</td>
              </tr>
              <tr>
                <th>Referencia</th>
                <td colSpan={3}>{q.ref || '—'}</td>
              </tr>
              {q.enduser && (
                <tr>
                  <th>Usuario Final</th>
                  <td colSpan={3}>{q.enduser}</td>
                </tr>
              )}
              <tr className="doc-row-elaborado">
                <th>Elaborado por</th>
                <td colSpan={3}>{sessionUser?.name || '—'}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* I. Scope */}
        <div className="doc-section">
          <div className="doc-section-title">I. ALCANCE DE LOS TRABAJOS</div>
          <EditableList items={q.scope} listKey="scope" />
        </div>

        {/* II. Valuation */}
        <div className="doc-section">
          <div className="doc-section-title">II. VALORIZACIÓN DE TRABAJOS</div>
          <table className="doc-valuation">
            <thead>
              <tr>
                <th className="val-expand no-print" />
                <th className="val-num">N°</th>
                <th>Descripción</th>
                <th className="text-right">Valor Neto ({currencyInfo.displaySymbol})</th>
              </tr>
            </thead>
            <tbody>
              {buildQuotationValuationRows(q, expandedCats).map(row => {
                const items = (q.items[row.cat.id] || []).filter(it => it.cant > 0 && it.desc)
                const isOpen = row.details.length > 0
                const displayRowVenta = convertAmount(row.venta, currencyInfo.rate)
                return (
                  <React.Fragment key={row.cat.id}>
                    <tr className={`doc-valuation-row ${isOpen ? 'doc-row-expanded' : ''}`}>
                      <td className="val-expand no-print">
                        {items.length > 0 && (
                          <label
                            className="doc-expand-toggle"
                            title={isOpen ? 'Ocultar detalle' : 'Ver detalle'}
                          >
                            <input
                              type="checkbox"
                              checked={expandedCats.has(row.cat.id)}
                              onChange={() => toggleCat(row.cat.id)}
                            />
                            <span className="doc-expand-icon">{isOpen ? '▾' : '▸'}</span>
                          </label>
                        )}
                      </td>
                      <td className="val-num">{row.rowNumber}</td>
                      <td>{row.cat.label}</td>
                      <td className="text-right mono">
                        {currencyInfo.currency === 'CLP'
                          ? fmtCLP.format(displayRowVenta)
                          : formatCurrency(displayRowVenta, currencyInfo.currency, 2)}
                      </td>
                    </tr>
                    {/* Detalle expandido: solo descripción, cantidad y unidad —
                        sin valores unitarios ni totales de línea. */}
                    {row.details.map(({ item, meta }) => (
                      <tr key={item.id} className="doc-detail-row no-print-detail">
                        <td className="doc-detail-indent" colSpan={2} />
                        <td className="doc-detail-desc" colSpan={2}>
                          <span className="doc-detail-bullet">·</span>
                          <span className="doc-detail-name">{item.desc}</span>
                          <span className="doc-detail-meta">{meta}</span>
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="doc-subtotal">
                <td colSpan={3}>Subtotal Neto</td>
                <td className="text-right mono">
                  {currencyInfo.currency === 'CLP'
                    ? fmtCLP.format(displayVenta)
                    : formatCurrency(displayVenta, currencyInfo.currency, 2)}
                </td>
              </tr>
              <tr className="doc-iva-row">
                <td colSpan={3}>IVA ({q.iva}%)</td>
                <td className="text-right mono">
                  {currencyInfo.currency === 'CLP'
                    ? fmtCLP.format(displayIva)
                    : formatCurrency(displayIva, currencyInfo.currency, 2)}
                </td>
              </tr>
              <tr className="doc-total">
                <td colSpan={3}>TOTAL CON IVA</td>
                <td className="text-right mono">
                  {currencyInfo.currency === 'CLP'
                    ? fmtCLP.format(displayConIva)
                    : formatCurrency(displayConIva, currencyInfo.currency, 2)}
                </td>
              </tr>
              {q.uf > 0 && currencyInfo.currency !== 'UF' && (
                <tr className="doc-uf">
                  <td colSpan={3}>Equivalente en UF (ref. {fmtCLP.format(q.uf)}/UF)</td>
                  <td className="text-right mono">{enUF.toFixed(2)} UF</td>
                </tr>
              )}
              {q.usd > 0 && currencyInfo.currency !== 'USD' && (
                <tr className="doc-usd">
                  <td colSpan={3}>Equivalente en USD (ref. {fmtCLP.format(q.usd)}/USD)</td>
                  <td className="text-right mono">{(conIva / q.usd).toFixed(2)} USD$</td>
                </tr>
              )}
            </tfoot>
          </table>
        </div>

        {/* III. Exclusions */}
        <div className="doc-section">
          <div className="doc-section-title">III. EXCLUSIONES</div>
          <EditableList items={q.exclusions} listKey="exclusions" />
        </div>

        {/* IV. Commercial */}
        <div className="doc-section">
          <div className="doc-section-title">IV. CONDICIONES COMERCIALES</div>
          <EditableList items={q.commercial} listKey="commercial" />
        </div>

        {/* Footer */}
        <div className="doc-footer">
          <div className="doc-footer-text">
            <p>Esta cotización es válida según las condiciones indicadas en el punto IV.</p>
            <p>
              Ingeniería y Servicios Bravo SPA &nbsp;·&nbsp; RUT: 77.175.319-1 &nbsp;·&nbsp; Tel.
              +56 (9) 90943080
            </p>
          </div>
          <div className="doc-footer-stamp">
            <div className="doc-footer-stamp-line" />
            <p>Firma y Timbre</p>
            <p>Representante Autorizado</p>
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Main Quotations ────────────────────────────────────────────────────────────

export const Quotations: React.FC<{
  onNavigateToMaintenance?: () => void
  onNavigateToInvoices?: (quotationId: string) => void
}> = ({ onNavigateToMaintenance, onNavigateToInvoices }) => {
  const [view, setView] = useState<'list' | 'edit'>('list')
  const [syncing, setSyncing] = useState(false)
  const [syncStatus, setSyncStatus] = useState<'idle' | 'ok' | 'err'>('idle')
  const { activeTab, setTab, unsaved, saveActive, reloadActive } = useMaestro()
  const active = useActiveQuotation()
  const intent = useUiActions(s => s.intent)

  // El asistente pidió abrir esta cotización (y quizás su PDF).
  useEffect(() => {
    if (!intent || active?.id !== intent.id) return
    setView('edit')
    if (intent.pdf) setTab('coti')
    else useUiActions.setState({ intent: null })
  }, [intent, active?.id, setTab])

  const goList = () => {
    // Fire-and-forget: no bloqueamos la navegación, pero si falla (p.ej. sin
    // cliente asignado, o red caída) el usuario debe enterarse — "unsaved"
    // queda en true y el punto naranja sigue visible al reabrir esta cotización.
    if (unsaved) {
      saveActive().catch(err => {
        showToast(
          `No se pudo sincronizar con el servidor: ${err instanceof Error ? err.message : 'error desconocido'}.\n` +
            'Tus cambios quedaron guardados solo en este navegador.',
          'error'
        )
      })
    }
    setView('list')
  }

  const goEdit = () => setView('edit')

  const handleSync = async () => {
    setSyncing(true)
    setSyncStatus('idle')
    try {
      await saveActive()
      setSyncStatus('ok')
    } catch (err) {
      await reportSaveError(err, reloadActive)
      setSyncStatus('err')
    } finally {
      setSyncing(false)
      setTimeout(() => setSyncStatus('idle'), 3000)
    }
  }

  return (
    <div className="quotations-root">
      {view === 'list' ? (
        <QuotationsList
          onEdit={goEdit}
          onNavigateToMaintenance={onNavigateToMaintenance}
          onNavigateToInvoices={onNavigateToInvoices}
        />
      ) : (
        <div className="q-editor">
          {/* Editor header */}
          <div className="q-editor-header">
            <button type="button" className="btn-back" onClick={goList}>
              ← Listado
            </button>
            <div className="q-editor-title">
              <span className="q-correlative">{active?.correlative ?? '—'}</span>
              <span className="q-editor-client">{active?.client_name || 'Sin cliente'}</span>
              {unsaved && <span className="q-unsaved-dot" title="Cambios sin guardar" />}
            </div>
            <button
              type="button"
              className={`btn-sync${syncing ? ' btn-sync-loading' : ''}${syncStatus === 'ok' ? ' btn-sync-ok' : ''}${syncStatus === 'err' ? ' btn-sync-err' : ''}`}
              onClick={handleSync}
              disabled={syncing}
              title="Forzar sincronización al backend"
            >
              {syncing ? (
                <span className="btn-spinner btn-spinner-sm" />
              ) : syncStatus === 'ok' ? (
                <span>✓</span>
              ) : syncStatus === 'err' ? (
                <span>✕</span>
              ) : (
                <span>⇅</span>
              )}
              {syncing
                ? 'Sincronizando…'
                : syncStatus === 'ok'
                  ? 'Sincronizado'
                  : syncStatus === 'err'
                    ? 'Error al sync'
                    : 'Forzar sync'}
            </button>
            <div className="q-editor-tabs">
              <button
                type="button"
                className={`q-tab ${activeTab === 'base' ? 'q-tab-active' : ''}`}
                onClick={() => setTab('base')}
              >
                Base
              </button>
              <button
                type="button"
                className={`q-tab ${activeTab === 'costeo' ? 'q-tab-active' : ''}`}
                onClick={() => setTab('costeo')}
              >
                Costeo
              </button>
              <button
                type="button"
                className={`q-tab ${activeTab === 'coti' ? 'q-tab-active' : ''}`}
                onClick={() => setTab('coti')}
              >
                Cotización
              </button>
              <button
                type="button"
                className={`q-tab ${activeTab === 'actividad' ? 'q-tab-active' : ''}`}
                onClick={() => setTab('actividad')}
              >
                Actividad
              </button>
            </div>
          </div>

          {/* Tab content */}
          <div className="q-tab-content">
            {activeTab === 'base' && <TabBase />}
            {activeTab === 'costeo' && <TabCosteo />}
            {activeTab === 'coti' && <TabCotizacion />}
            {activeTab === 'actividad' && active && <ActivityPanel quotationId={active.id} />}
          </div>
        </div>
      )}
    </div>
  )
}

export default Quotations
