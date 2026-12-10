// Agente orquestado: estado de las tareas en segundo plano, plan, preguntas y
// costo por tarea y por paso. Aditiva: no cambia datos existentes.

exports.shorthands = undefined

exports.up = pgm => {
  pgm.sql(`
    ALTER TABLE agent_runs
      ADD COLUMN IF NOT EXISTS phase          TEXT,
      ADD COLUMN IF NOT EXISTS plan           JSONB,
      ADD COLUMN IF NOT EXISTS questions      JSONB,
      ADD COLUMN IF NOT EXISTS answers        JSONB,
      ADD COLUMN IF NOT EXISTS state          JSONB,
      ADD COLUMN IF NOT EXISTS result         JSONB,
      ADD COLUMN IF NOT EXISTS cost_usd       NUMERIC(10,4) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS task_cap_usd   NUMERIC(10,4),
      ADD COLUMN IF NOT EXISTS step_cap       INT,
      ADD COLUMN IF NOT EXISTS lease_until    TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS review_retries INT NOT NULL DEFAULT 0;

    ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_status_check;
    ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_status_check CHECK (status IN (
      'planning', 'waiting_answers', 'queued', 'running', 'needs_input',
      'done', 'budget_exhausted', 'error', 'cancelled'));

    ALTER TABLE agent_steps
      ADD COLUMN IF NOT EXISTS model    TEXT,
      ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(10,4);
  `)
}

exports.down = pgm => {
  pgm.sql(`
    UPDATE agent_runs SET status = 'error'
      WHERE status IN ('planning', 'waiting_answers', 'queued', 'cancelled');
    ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_status_check;
    ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_status_check CHECK (status IN (
      'running', 'done', 'needs_input', 'budget_exhausted', 'error'));
    ALTER TABLE agent_runs
      DROP COLUMN IF EXISTS phase, DROP COLUMN IF EXISTS plan,
      DROP COLUMN IF EXISTS questions, DROP COLUMN IF EXISTS answers,
      DROP COLUMN IF EXISTS state, DROP COLUMN IF EXISTS result,
      DROP COLUMN IF EXISTS cost_usd, DROP COLUMN IF EXISTS task_cap_usd,
      DROP COLUMN IF EXISTS step_cap, DROP COLUMN IF EXISTS lease_until,
      DROP COLUMN IF EXISTS review_retries;
    ALTER TABLE agent_steps DROP COLUMN IF EXISTS model, DROP COLUMN IF EXISTS cost_usd;
  `)
}
