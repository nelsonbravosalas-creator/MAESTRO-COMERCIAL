import React, { useEffect, useState, useCallback, useMemo } from 'react'
import '../styles/Dashboard.css'
import { useMaestro, fmtCLP, calcTotals, calcCat } from '../stores/maestro-store'
import api from '../api/api'
import type { CategoryId, AgingTramo, CarteraData, CycleTimes, MarginAnalysisRow } from '../types'
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as ChartTooltip,
  AreaChart,
  Area,
  LabelList,
} from 'recharts'

// ── Constants ────────────────────────────────────────────────────

const AGING_TRAMOS = [
  { key: 'al_dia', label: 'Al día', color: '#059669' },
  { key: 'vencida_1_30', label: 'Vencida 1–30 días', color: '#d97706' },
  { key: 'vencida_31_60', label: 'Vencida 31–60 días', color: '#ea580c' },
  { key: 'vencida_61_90', label: 'Vencida 61–90 días', color: '#dc2626' },
  { key: 'vencida_90_mas', label: 'Vencida +90 días', color: '#7f1d1d' }, // gitleaks:allow (falso positivo: clave de tramo, no una API key)
]

const STATUS_CFG = [
  { key: 'Borrador', color: '#94a3b8' },
  { key: 'Emitida', color: '#64748b' },
  { key: 'Enviada', color: '#2563eb' },
  { key: 'Adjudicada', color: '#059669' },
  { key: 'Perdida', color: '#dc2626' },
  { key: 'Anulada', color: '#374151' },
] as const

const CAT_COLORS: Record<string, string> = {
  mo: '#2563eb',
  log: '#0891b2',
  mat: '#059669',
  rep: '#7c3aed',
  ins: '#d97706',
  mec: '#7c2d12',
  ele: '#a16207',
  cu: '#b45309',
}
const CAT_LABELS: Record<string, string> = {
  mo: 'M. de Obra',
  log: 'Logística',
  mat: 'Materiales',
  rep: 'Repuestos',
  ins: 'Insumos',
  mec: 'Mat. Mecánico',
  ele: 'Mat. Eléctricos',
  cu: 'Piping Cobre',
}

const TOOLTIP_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: '8px',
  color: 'var(--text)',
  fontSize: '12px',
  boxShadow: 'var(--shadow-lg)',
}

// ── Helpers ──────────────────────────────────────────────────────

function fmtM(v: number): string {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`
  if (v >= 1_000) return `$${(v / 1_000).toFixed(0)}K`
  return `$${Math.round(v)}`
}

function lastNMonths(n: number) {
  const result: { key: string; label: string }[] = []
  const now = new Date()
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const label = d.toLocaleDateString('es-CL', { month: 'short', year: '2-digit' })
    result.push({ key, label })
  }
  return result
}

// ── KPIs from API ────────────────────────────────────────────────

interface KPIs {
  clientes_activos: number
  cotizaciones_abiertas: number
  proyectos_en_curso: number
  total_facturado: number
  total_gasto_obra: number
  margen_bruto_pct: number
  pipeline_cotizaciones: number
}

// ── Main Component ───────────────────────────────────────────────

export const Dashboard: React.FC = () => {
  const { quotations: allQuotations, clients, apiReady, forceSyncAll } = useMaestro()
  // El pipeline de ventas es sobre cotizaciones de proyecto puntual — los
  // contratos de mantención tienen su propio panel en "Mantenciones".
  const quotations = useMemo(
    () => allQuotations.filter(q => q.kind !== 'maintenance'),
    [allQuotations]
  )
  const [kpis, setKpis] = useState<KPIs | null>(null)
  const [loading, setLoading] = useState(true)
  const [cartera, setCartera] = useState<CarteraData | null>(null)
  const [loadingCartera, setLoadingCartera] = useState(true)
  const [cycleTimes, setCycleTimes] = useState<CycleTimes | null>(null)
  const [aging, setAging] = useState<AgingTramo[]>([])
  const [marginAnalysis, setMarginAnalysis] = useState<MarginAnalysisRow[]>([])

  const fetchKPIs = useCallback(
    () =>
      api
        .getKPIs()
        .then((data: any) => setKpis(data.kpis ?? data))
        .catch(() => {}),
    []
  )

  useEffect(() => {
    fetchKPIs().finally(() => setLoading(false))
    api
      .getCartera()
      .then(d => setCartera(d.cartera))
      .catch(() => {})
      .finally(() => setLoadingCartera(false))
    api
      .getCycleTimes()
      .then(d => setCycleTimes(d.cycle_times))
      .catch(() => {})
    api
      .getAging()
      .then(d => setAging(d.aging))
      .catch(() => {})
    api
      .getMarginAnalysis()
      .then(d => setMarginAnalysis(d.analysis))
      .catch(() => {})
  }, [fetchKPIs])

  const handleForceSync = useCallback(async () => {
    const result = await forceSyncAll()
    fetchKPIs()
    return result
  }, [forceSyncAll, fetchKPIs])

  // ── Derived data ─────────────────────────────────────────────

  const activeQuotes = useMemo(() => quotations.filter(q => q.status !== 'Anulada'), [quotations])

  const pipeline = useMemo(
    () =>
      quotations
        .filter(q => ['Emitida', 'Enviada'].includes(q.status))
        .reduce((s, q) => s + (q.total ?? 0), 0),
    [quotations]
  )

  const totalAdjudicado = useMemo(
    () => quotations.filter(q => q.status === 'Adjudicada').reduce((s, q) => s + (q.total ?? 0), 0),
    [quotations]
  )

  const adjCount = useMemo(
    () => quotations.filter(q => q.status === 'Adjudicada').length,
    [quotations]
  )
  const perdCount = useMemo(
    () => quotations.filter(q => q.status === 'Perdida').length,
    [quotations]
  )
  // Sin cotizaciones cerradas no hay tasa: se muestra "—" en neutro, no 0% en rojo.
  const tasaExito =
    adjCount + perdCount > 0 ? Math.round((adjCount / (adjCount + perdCount)) * 100) : null

  const avgMargin = useMemo(() => {
    const relevant = activeQuotes.filter(q => (q.total ?? 0) > 0)
    if (relevant.length === 0) return null
    let venta = 0,
      costo = 0
    relevant.forEach(q => {
      const t = calcTotals(q)
      venta += t.venta
      costo += t.costo
    })
    return venta > 0 ? ((venta - costo) / venta) * 100 : null
  }, [activeQuotes])

  const ticketPromedio = useMemo(() => {
    const relevant = activeQuotes.filter(q => (q.total ?? 0) > 0)
    return relevant.length > 0
      ? relevant.reduce((s, q) => s + (q.total ?? 0), 0) / relevant.length
      : 0
  }, [activeQuotes])

  // Monthly trend (last 6 months)
  const monthlyData = useMemo(() => {
    const months = lastNMonths(6)
    const map: Record<string, { month: string; pipeline: number; adjudicado: number }> = {}
    months.forEach(m => {
      map[m.key] = { month: m.label, pipeline: 0, adjudicado: 0 }
    })
    quotations.forEach(q => {
      if (!q.date) return
      const key = q.date.slice(0, 7)
      if (!map[key]) return
      const total = q.total ?? 0
      if (['Emitida', 'Enviada'].includes(q.status)) map[key].pipeline += total
      else if (q.status === 'Adjudicada') map[key].adjudicado += total
    })
    return Object.values(map)
  }, [quotations])

  // Status pie (by amount; fallback to count)
  const statusPie = useMemo(() => {
    const rows = STATUS_CFG.map(s => ({
      name: s.key,
      color: s.color,
      value: quotations.filter(q => q.status === s.key).reduce((a, q) => a + (q.total ?? 0), 0),
      count: quotations.filter(q => q.status === s.key).length,
    }))
    const hasAmounts = rows.some(r => r.value > 0)
    return rows
      .map(r => ({ ...r, pieValue: hasAmounts ? r.value : r.count }))
      .filter(r => r.count > 0)
  }, [quotations])

  // Top 5 clients by amount
  const topClients = useMemo(() => {
    const byClient: Record<string, number> = {}
    activeQuotes.forEach(q => {
      const name = q.client_name || 'Sin cliente'
      byClient[name] = (byClient[name] ?? 0) + (q.total ?? 0)
    })
    return Object.entries(byClient)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, value]) => ({
        name: name.length > 22 ? name.slice(0, 22) + '…' : name,
        value,
      }))
  }, [activeQuotes])

  // Category distribution
  const catData = useMemo(() => {
    const cats: Record<string, number> = {
      mo: 0,
      log: 0,
      mat: 0,
      rep: 0,
      ins: 0,
      mec: 0,
      ele: 0,
      cu: 0,
    }
    activeQuotes.forEach(q => {
      if (!q.items || !q.categories?.length) return
      ;(['mo', 'log', 'mat', 'rep', 'ins', 'mec', 'ele', 'cu'] as CategoryId[]).forEach(cat => {
        cats[cat] += calcCat(cat, q.categories, q.items).venta
      })
    })
    return Object.entries(cats)
      .map(([cat, value]) => ({ name: CAT_LABELS[cat], value, color: CAT_COLORS[cat] }))
      .filter(c => c.value > 0)
      .sort((a, b) => b.value - a.value)
  }, [activeQuotes])

  // Recent 8 quotes (newest first)
  const recentQuotes = useMemo(
    () => [...quotations].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')).slice(0, 8),
    [quotations]
  )

  // ── Render ───────────────────────────────────────────────────

  return (
    <div className="dashboard-container">
      {/* Header */}
      <div className="dashboard-header">
        <div>
          <h1>Dashboard</h1>
          <p className="dashboard-subtitle">
            {apiReady
              ? 'Conectado al servidor — datos en tiempo real'
              : 'Modo offline — datos locales'}
            <span className={`badge ${apiReady ? 'online' : 'offline'}`} style={{ marginLeft: 8 }}>
              {apiReady ? 'Online' : 'Offline'}
            </span>
          </p>
        </div>
        <SyncButton onSync={handleForceSync} />
      </div>

      {/* KPI Grid (6 cards) */}
      <div className="kpi-grid kpi-grid--6">
        <KpiCard
          label="Pipeline Ventas"
          value={fmtCLP.format(kpis?.pipeline_cotizaciones ?? pipeline)}
          sub={`${activeQuotes.filter(q => ['Emitida', 'Enviada'].includes(q.status)).length} cotizaciones abiertas`}
          loading={loading}
          accent="#2563eb"
        />
        <KpiCard
          label="Total Adjudicado"
          value={fmtCLP.format(totalAdjudicado)}
          sub={`${adjCount} contrato${adjCount !== 1 ? 's' : ''} ganado${adjCount !== 1 ? 's' : ''}`}
          loading={false}
          accent="#059669"
        />
        <KpiCard
          label="Tasa de Éxito"
          value={tasaExito !== null ? `${tasaExito}%` : '—'}
          sub={`${adjCount} adj. / ${perdCount} perd.`}
          loading={false}
          accent={
            tasaExito === null
              ? 'var(--text-muted)'
              : tasaExito >= 60
                ? '#059669'
                : tasaExito >= 40
                  ? '#f59e0b'
                  : '#dc2626'
          }
        />
        <KpiCard
          label="Margen Promedio"
          value={avgMargin !== null ? `${avgMargin.toFixed(1)}%` : '—'}
          sub="sobre venta neta"
          loading={false}
          accent="#7c3aed"
        />
        <KpiCard
          label="Ticket Promedio"
          value={ticketPromedio > 0 ? fmtM(ticketPromedio) : '—'}
          sub="por cotización activa"
          loading={false}
          accent="#0891b2"
        />
        <KpiCard
          label="Clientes Activos"
          value={String(kpis?.clientes_activos ?? clients.length)}
          sub={`${quotations.length} cotizaciones en total`}
          loading={false}
          accent="#d97706"
        />
      </div>

      {/* Embudo de cartera */}
      <div className="kpi-grid kpi-grid--4">
        <KpiCard
          label="Adjudicado Total"
          value={cartera ? fmtCLP.format(cartera.adjudicado_total) : '—'}
          sub="contratos ganados"
          loading={loadingCartera}
          accent="#059669"
        />
        <KpiCard
          label="Por Facturar"
          value={cartera ? fmtCLP.format(cartera.pendiente_facturar) : '—'}
          sub="adjudicado sin factura"
          loading={loadingCartera}
          accent="#0891b2"
        />
        <KpiCard
          label="Por Cobrar"
          value={cartera ? fmtCLP.format(cartera.facturado_por_cobrar) : '—'}
          sub="facturado pendiente pago"
          loading={loadingCartera}
          accent="#d97706"
        />
        <KpiCard
          label="Cobrado este Mes"
          value={cartera ? fmtCLP.format(cartera.cobrado_mes) : '—'}
          sub="ingresos confirmados"
          loading={loadingCartera}
          accent="#7c3aed"
        />
      </div>

      {/* Ciclo comercial */}
      <div className="dashboard-card chart-card" style={{ marginBottom: 24 }}>
        <h3 className="chart-title">Tiempo de Ciclo Comercial (promedio)</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16 }}>
          {[
            { label: 'Elaboración', value: cycleTimes?.avg_draft_to_sent, unit: 'días' },
            { label: 'Decisión cliente', value: cycleTimes?.avg_sent_to_awarded, unit: 'días' },
            { label: 'A primera factura', value: cycleTimes?.avg_awarded_to_invoice, unit: 'días' },
            { label: 'A cobro', value: cycleTimes?.avg_invoice_to_paid, unit: 'días' },
          ].map(({ label, value, unit }) => (
            <div
              key={label}
              style={{
                textAlign: 'center',
                padding: '16px 8px',
                background: 'var(--surface-muted)',
                borderRadius: 8,
              }}
            >
              <div style={{ fontSize: '1.6rem', fontWeight: 700, color: 'var(--text)' }}>
                {value != null ? value : '—'}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2 }}>
                {unit}
              </div>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                {label}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Row 1: Tendencia mensual + Distribución estado */}
      <div className="dash-row dash-row--6-4">
        <div className="dashboard-card chart-card">
          <h3 className="chart-title">Tendencia de Pipeline — Últimos 6 Meses</h3>
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={monthlyData} margin={{ top: 10, right: 10, bottom: 0, left: 10 }}>
              <defs>
                <linearGradient id="gPipeline" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="gAdj" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#059669" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#059669" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis
                dataKey="month"
                tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: 'var(--text-muted)', fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                tickFormatter={fmtM}
                width={60}
              />
              <ChartTooltip
                contentStyle={TOOLTIP_STYLE}
                formatter={(v: any, name: any) => [fmtCLP.format(Number(v)), name]}
              />
              <Area
                type="monotone"
                dataKey="pipeline"
                name="En Cartera"
                stroke="#2563eb"
                fill="url(#gPipeline)"
                strokeWidth={2}
                dot={false}
              />
              <Area
                type="monotone"
                dataKey="adjudicado"
                name="Adjudicado"
                stroke="#059669"
                fill="url(#gAdj)"
                strokeWidth={2}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
          <div className="chart-legend-row">
            <span className="chart-legend-dot" style={{ background: '#2563eb' }} />
            <span className="chart-legend-label">En Cartera</span>
            <span className="chart-legend-dot" style={{ background: '#059669', marginLeft: 16 }} />
            <span className="chart-legend-label">Adjudicado</span>
          </div>
        </div>

        <div className="dashboard-card chart-card">
          <h3 className="chart-title">Estado del Pipeline</h3>
          {statusPie.length > 0 ? (
            <>
              <div className="donut-wrap">
                <ResponsiveContainer width="100%" height={180}>
                  <PieChart>
                    <Pie
                      data={statusPie}
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={78}
                      paddingAngle={2}
                      dataKey="pieValue"
                      strokeWidth={0}
                    >
                      {statusPie.map((s, i) => (
                        <Cell key={i} fill={s.color} />
                      ))}
                    </Pie>
                    <ChartTooltip
                      contentStyle={TOOLTIP_STYLE}
                      formatter={(_v: any, _name: any, props: any) => {
                        const p = props.payload
                        return [
                          p.value > 0
                            ? `${fmtCLP.format(p.value)} · ${p.count} cot.`
                            : `${p.count} cotización(es)`,
                          p.name,
                        ]
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="donut-center-label">
                  <span className="donut-total">{quotations.length}</span>
                  <span className="donut-sub">cotizaciones</span>
                </div>
              </div>
              <div className="pie-legend">
                {statusPie.map(s => (
                  <div key={s.name} className="pie-legend-item">
                    <span className="pie-dot" style={{ background: s.color }} />
                    <span className="pie-name">{s.name}</span>
                    <span className="pie-count">{s.count}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="chart-empty">Sin cotizaciones registradas</div>
          )}
        </div>
      </div>

      {/* Row 2: Top clientes + Por categoría */}
      <div className="dash-row dash-row--5-5">
        <div className="dashboard-card chart-card">
          <h3 className="chart-title">Top Clientes por Monto Cotizado</h3>
          {topClients.length > 0 ? (
            <ResponsiveContainer width="100%" height={210}>
              <BarChart
                data={topClients}
                layout="vertical"
                margin={{ top: 4, right: 80, bottom: 0, left: 8 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                <XAxis
                  type="number"
                  tick={{ fill: 'var(--text-muted)', fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={fmtM}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  tick={{ fill: 'var(--text-secondary)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  width={120}
                />
                <ChartTooltip
                  contentStyle={TOOLTIP_STYLE}
                  formatter={(v: any) => [fmtCLP.format(Number(v)), 'Total cotizado']}
                />
                <Bar dataKey="value" fill="#2563eb" radius={[0, 4, 4, 0]}>
                  <LabelList
                    dataKey="value"
                    position="right"
                    formatter={(v: any) => fmtM(Number(v))}
                    style={{ fill: 'var(--text-muted)', fontSize: 10 }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="chart-empty">Sin clientes con cotizaciones activas</div>
          )}
        </div>

        <div className="dashboard-card chart-card">
          <h3 className="chart-title">Distribución por Categoría de Trabajo</h3>
          {catData.length > 0 ? (
            <ResponsiveContainer width="100%" height={210}>
              <BarChart data={catData} margin={{ top: 4, right: 10, bottom: 0, left: 10 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis
                  dataKey="name"
                  tick={{ fill: 'var(--text-muted)', fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: 'var(--text-muted)', fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={fmtM}
                  width={55}
                />
                <ChartTooltip
                  contentStyle={TOOLTIP_STYLE}
                  formatter={(v: any) => [fmtCLP.format(Number(v)), 'Venta neta']}
                />
                <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                  {catData.map((c, i) => (
                    <Cell key={i} fill={c.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="chart-empty">
              Agrega ítems a las cotizaciones para ver la distribución por categoría
            </div>
          )}
        </div>
      </div>

      {/* Aging de cobranza */}
      <div className="dashboard-card chart-card" style={{ marginBottom: 24 }}>
        <h3 className="chart-title">Aging de Cobranza</h3>
        {aging.length === 0 ? (
          <div className="chart-empty">Sin facturas pendientes</div>
        ) : (
          <table className="recent-table">
            <thead>
              <tr>
                <th>Tramo</th>
                <th style={{ textAlign: 'right' }}>Facturas</th>
                <th style={{ textAlign: 'right' }}>Monto total</th>
                <th style={{ textAlign: 'right' }}>Pendiente cobro</th>
              </tr>
            </thead>
            <tbody>
              {AGING_TRAMOS.map(tramo => {
                const row = aging.find(r => r.tramo === tramo.key)
                if (!row) return null
                return (
                  <tr key={tramo.key}>
                    <td>
                      <span style={{ color: tramo.color, fontWeight: 600 }}>{tramo.label}</span>
                    </td>
                    <td style={{ textAlign: 'right' }}>{row.cantidad}</td>
                    <td style={{ textAlign: 'right' }}>{fmtCLP.format(row.monto_total)}</td>
                    <td style={{ textAlign: 'right', color: tramo.color, fontWeight: 600 }}>
                      {fmtCLP.format(row.monto_pendiente)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Análisis margen real vs presupuestado */}
      {marginAnalysis.length > 0 && (
        <div className="dashboard-card chart-card" style={{ marginBottom: 24 }}>
          <h3 className="chart-title">Rentabilidad Real vs. Presupuestada — Proyectos Cerrados</h3>
          <table className="recent-table">
            <thead>
              <tr>
                <th>Correlativo</th>
                <th>Cliente</th>
                <th style={{ textAlign: 'right' }}>Margen presup.</th>
                <th style={{ textAlign: 'right' }}>Margen real</th>
                <th style={{ textAlign: 'right' }}>Desvío</th>
              </tr>
            </thead>
            <tbody>
              {marginAnalysis.map(r => {
                const desvio = r.margen_real_pct - r.margen_presupuestado_pct
                const desvioColor = desvio >= -5 ? '#059669' : desvio >= -10 ? '#d97706' : '#dc2626'
                return (
                  <tr key={r.id}>
                    <td className="cell-mono">{r.correlative}</td>
                    <td>{r.client_name}</td>
                    <td style={{ textAlign: 'right' }}>
                      {r.margen_presupuestado_pct?.toFixed(1)}%
                    </td>
                    <td style={{ textAlign: 'right' }}>{r.margen_real_pct?.toFixed(1)}%</td>
                    <td style={{ textAlign: 'right', color: desvioColor, fontWeight: 700 }}>
                      {desvio > 0 ? '+' : ''}
                      {desvio?.toFixed(1)} pp
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Recent quotes table */}
      <div className="dashboard-card chart-card">
        <h3 className="chart-title">Cotizaciones Recientes</h3>
        <div className="recent-table-wrap">
          <table className="recent-table">
            <thead>
              <tr>
                <th>N°</th>
                <th>Cliente</th>
                <th>Referencia de Obra</th>
                <th>Fecha</th>
                <th>Est. Comercial</th>
                <th>Est. Operativo</th>
                <th style={{ textAlign: 'right' }}>Total Neto</th>
              </tr>
            </thead>
            <tbody>
              {recentQuotes.length === 0 ? (
                <tr>
                  <td colSpan={7} className="empty-row">
                    Sin cotizaciones registradas
                  </td>
                </tr>
              ) : (
                recentQuotes.map(q => {
                  const statusColor = STATUS_CFG.find(s => s.key === q.status)?.color ?? '#64748b'
                  return (
                    <tr key={q.id}>
                      <td className="cell-mono">{q.correlative}</td>
                      <td className="cell-name">{q.client_name || '—'}</td>
                      <td className="cell-ref">{q.ref || '—'}</td>
                      <td className="cell-date">
                        {q.date
                          ? new Date(q.date + 'T12:00:00').toLocaleDateString('es-CL', {
                              day: '2-digit',
                              month: 'short',
                              year: '2-digit',
                            })
                          : '—'}
                      </td>
                      <td>
                        <span
                          className="status-pill"
                          style={{
                            background: statusColor + '20',
                            color: statusColor,
                            borderColor: statusColor + '50',
                          }}
                        >
                          {q.status}
                        </span>
                      </td>
                      <td className="cell-oper">{q.operState || '—'}</td>
                      <td className="cell-amount">{fmtCLP.format(q.total ?? 0)}</td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
        {quotations.length > 8 && (
          <p className="table-footer-note">
            Mostrando las 8 cotizaciones más recientes de {quotations.length} en total.
          </p>
        )}
      </div>
    </div>
  )
}

// ── Sync Button ──────────────────────────────────────────────────

type SyncPhase = 'idle' | 'syncing' | 'done' | 'error'
interface SyncResult {
  pushed: number
  pulled: number
  errors: number
}

function SyncButton({ onSync }: { onSync: () => Promise<SyncResult> }) {
  const [phase, setPhase] = useState<SyncPhase>('idle')
  const [result, setResult] = useState<SyncResult | null>(null)

  const handleClick = async () => {
    if (phase === 'syncing') return
    setPhase('syncing')
    setResult(null)
    try {
      const r = await onSync()
      setResult(r)
      setPhase(r.errors > 0 ? 'error' : 'done')
    } catch {
      setPhase('error')
    }
    setTimeout(() => setPhase('idle'), 4500)
  }

  const label = (() => {
    if (phase === 'syncing') return 'Sincronizando…'
    if (phase === 'done' && result) {
      const total = result.pushed + result.pulled
      return total === 0
        ? 'Todo al día'
        : `${total} ${total === 1 ? 'elemento' : 'elementos'} actualizados`
    }
    if (phase === 'error')
      return result?.errors
        ? `${result.errors} error${result.errors > 1 ? 'es' : ''}`
        : 'Error de conexión'
    return 'Forzar Sincronización'
  })()

  return (
    <button
      type="button"
      className={`sync-btn sync-btn--${phase}`}
      onClick={handleClick}
      disabled={phase === 'syncing'}
      title="Sube cotizaciones locales al servidor y descarga las que falten"
    >
      <span className="sync-btn__icon">
        {phase === 'idle' && <IconSync />}
        {phase === 'syncing' && <IconSpinner />}
        {phase === 'done' && <IconCheck />}
        {phase === 'error' && <IconWarn />}
      </span>
      <span className="sync-btn__label">{label}</span>
      {phase === 'done' && result && (result.pushed > 0 || result.pulled > 0) && (
        <span className="sync-btn__counts">
          {result.pushed > 0 && <span>↑{result.pushed}</span>}
          {result.pulled > 0 && <span>↓{result.pulled}</span>}
        </span>
      )}
    </button>
  )
}

function IconSync() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M1 4v6h6" />
      <path d="M23 20v-6h-6" />
      <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10" />
      <path d="M3.51 15a9 9 0 0 0 14.85 3.36L23 14" />
    </svg>
  )
}

function IconSpinner() {
  return (
    <svg
      className="spin"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
    >
      <path d="M12 2a10 10 0 1 0 10 10" />
    </svg>
  )
}

function IconCheck() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function IconWarn() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  )
}

// ── KPI Card ─────────────────────────────────────────────────────

interface KpiCardProps {
  label: string
  value: string
  sub: string
  loading: boolean
  accent: string
}

// El acento identifica la tarjeta (franja superior, decorativo, sin
// requisito de contraste) pero el MISMO color puro no siempre es legible
// como texto sobre --surface (ej. #2563eb: 2,83:1, bajo el 4,5:1 mínimo AA
// para texto normal — detectado por axe-core, T-07). Cada acento usa acá la
// variante "-text" ya pensada para leerse sobre --surface en los 3 temas.
const ACCENT_TEXT: Record<string, string> = {
  '#2563eb': 'var(--primary-text)',
  '#059669': 'var(--success-text)',
  '#7c3aed': 'var(--violet-text)',
  '#0891b2': 'var(--info-text)',
  '#d97706': 'var(--warning-text)',
}

function KpiCard({ label, value, sub, loading, accent }: KpiCardProps) {
  return (
    <div className="kpi-card" style={{ borderTopColor: accent }}>
      <p className="kpi-label">{label}</p>
      <p className="kpi-value" style={{ color: ACCENT_TEXT[accent] ?? accent }}>
        {loading ? <span className="kpi-skeleton" /> : value}
      </p>
      <p className="kpi-sub">{sub}</p>
    </div>
  )
}

export default Dashboard
