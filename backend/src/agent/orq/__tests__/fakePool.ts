// Base de datos falsa de las pruebas: filas sin tipar.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Pool } from 'pg'

// Base de datos falsa para las tareas: entiende solo las consultas que hacen
// runStore, runner, pendingActions y la auditoría de pasos.
export interface FakeRun {
  id: string
  user_id: string
  instruction: string
  status: string
  plan: unknown
  state: any
  result: any
  answers: unknown
  cost_usd: number
  task_cap_usd: number
  step_cap: number
  lease_until: number | null
  review_retries: number
  updated_at: Date
  created_at: Date
}

export function fakePool(opts: { monthSpend?: number; role?: string } = {}) {
  const runs = new Map<string, FakeRun>()
  const steps: any[] = []
  const pending: any[] = []
  const state = { monthSpend: opts.monthSpend ?? 0 }
  const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v)

  const query = async (sql: string, p: any[] = []): Promise<{ rows: any[]; rowCount: number }> => {
    const q = sql.replace(/\s+/g, ' ').trim()
    const out = (rows: any[]) => ({ rows, rowCount: rows.length })
    const run = (id: string) => runs.get(id)

    if (q.startsWith('INSERT INTO agent_runs')) {
      const r: FakeRun = {
        id: p[0],
        user_id: p[1],
        instruction: p[2],
        status: p[3],
        plan: json(p[5]),
        state: json(p[6]),
        cost_usd: p[7],
        task_cap_usd: p[8],
        step_cap: p[9],
        result: null,
        answers: null,
        lease_until: null,
        review_retries: 0,
        updated_at: new Date(),
        created_at: new Date(),
      }
      runs.set(r.id, r)
      return out([r])
    }
    if (q.includes('SUM(cost_usd)')) return out([{ total: state.monthSpend }])
    if (q.startsWith('SELECT role FROM users')) return out([{ role: opts.role ?? 'admin' }])
    if (q.startsWith('SELECT * FROM agent_runs WHERE id = $1 AND user_id = $2')) {
      const r = run(p[0])
      return out(r && r.user_id === p[1] ? [r] : [])
    }
    if (q.startsWith('SELECT status FROM agent_runs')) {
      const r = run(p[0])
      return out(r ? [{ status: r.status }] : [])
    }
    if (q.includes("SET status = 'queued', answers")) {
      const r = run(p[0])
      if (!r || r.user_id !== p[1] || r.status !== 'waiting_answers') return out([])
      r.status = 'queued'
      r.answers = json(p[2])
      return out([r])
    }
    if (q.includes("SET status = 'cancelled'") && q.includes('agent_runs')) {
      const r = run(p[0])
      const open = ['planning', 'waiting_answers', 'queued', 'running']
      if (!r || r.user_id !== p[1] || !open.includes(r.status)) return out([])
      r.status = 'cancelled'
      r.lease_until = null
      return out([r])
    }
    if (q.includes("SET status = 'queued', task_cap_usd")) {
      const r = run(p[0])
      if (!r || r.user_id !== p[1] || r.status !== 'budget_exhausted') return out([])
      r.status = 'queued'
      r.task_cap_usd += p[2]
      r.step_cap += p[3]
      return out([r])
    }
    if (q.includes("SET status = 'running', lease_until")) {
      const r = run(p[0])
      const libre = r && (r.lease_until === null || r.lease_until < Date.now())
      if (!r || !['queued', 'running'].includes(r.status) || !libre) return out([])
      r.status = 'running'
      r.lease_until = Date.now() + 270_000
      return out([r])
    }
    if (q.startsWith('UPDATE agent_runs SET state = $2')) {
      const r = run(p[0])
      if (r) {
        r.state = json(p[1])
        r.cost_usd += p[2]
        r.lease_until = Date.now() + 270_000
        r.updated_at = new Date()
      }
      return out([])
    }
    if (q.startsWith('UPDATE agent_runs SET lease_until = NULL')) {
      const r = run(p[0])
      if (r) r.lease_until = null
      return out([])
    }
    if (q.startsWith('UPDATE agent_runs SET status = $2')) {
      const r = run(p[0])
      if (r && r.status !== 'cancelled') {
        r.status = p[1]
        r.result = json(p[2])
        r.cost_usd += p[3]
        r.lease_until = null
        r.updated_at = new Date()
      }
      return out([])
    }
    if (q.startsWith('UPDATE agent_runs SET review_retries')) {
      const r = run(p[0])
      if (r) r.review_retries += 1
      return out([])
    }
    if (q.startsWith('INSERT INTO agent_steps')) {
      steps.push({ run_id: p[0], idx: p[2], tool: p[3] })
      return out([])
    }
    if (q.startsWith('SELECT id, expires_at FROM agent_pending_actions')) {
      return out(
        pending.filter(
          a => a.user_id === p[0] && a.tool === p[1] && a.args === p[2] && a.status === 'pending'
        )
      )
    }
    if (q.startsWith('INSERT INTO agent_pending_actions')) {
      const a = {
        id: `pa${pending.length + 1}`,
        run_id: p[0],
        user_id: p[2],
        tool: p[3],
        args: p[4],
        summary: p[5],
        status: 'pending',
        expires_at: new Date(Date.now() + 900_000),
      }
      pending.push(a)
      return out([a])
    }
    if (q.startsWith('UPDATE agent_pending_actions SET expires_at')) {
      const rows = pending.filter(a => a.run_id === p[0] && a.status === 'pending')
      for (const a of rows) a.expires_at = new Date(Date.now() + 900_000)
      return out(rows)
    }
    if (q.startsWith("UPDATE agent_pending_actions SET status = 'cancelled'")) {
      const rows = pending.filter(a => a.run_id === p[0] && a.status === 'pending')
      for (const a of rows) a.status = 'cancelled'
      return out(rows)
    }
    throw new Error(`fakePool: consulta no soportada: ${q.slice(0, 80)}`)
  }

  return { pool: { query } as unknown as Pool, runs, steps, pending, state }
}
