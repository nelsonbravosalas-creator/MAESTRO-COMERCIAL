# Agente orquestado — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El chatbot planifica, pregunta, ejecuta en segundo plano, revisa y actúa dentro de la app, repartiendo el trabajo entre varias IA vía OmniRoute.

**Architecture:** Se agrega `backend/src/agent/orq/` sobre el bucle actual: pasarela a OmniRoute, planificador, ejecutor por tramos y revisión. El estado vive en `agent_runs`. Con `ORQ_ENABLED=false` nada cambia.

**Tech Stack:** Express, TypeScript, PostgreSQL (node-pg-migrate), Zod, Vitest, React + Zustand, `@vercel/functions`, OmniRoute (API compatible con OpenAI), Cloudflare Tunnel.

**Spec:** `docs/superpowers/specs/2026-12-09-agente-orquestado-design.md`

## Global Constraints

- `ORQ_ENABLED=false` por defecto; con `false` el comportamiento actual no cambia y sus pruebas pasan sin editarse.
- Preguntas por tarea: 1 a 10, o ninguna.
- Topes: `ORQ_MAX_STEPS=20`, `ORQ_MAX_TASK_USD=1`, `ORQ_MAX_MONTH_USD=30`; aviso al 80 %.
- Cada llamada al modelo: máximo 90 s. Cada tramo: máximo 240 s. `maxDuration` de `api/index.ts`: 300.
- Todo texto saliente pasa por `scrubPii`.
- Ninguna escritura se ejecuta sin confirmación del usuario.
- Toda tabla o columna nueva de negocio respeta `tenant_id UUID NULL`.
- Dependencia nueva en `backend/package.json` **y** en el `package.json` raíz (AC-9.7).
- Textos visibles en español.
- Pruebas siempre con el modelo simulado: ninguna prueba llama a un proveedor real.
- No correr `migrate:down` ni reinicios: la base de producción es compartida.

## Review Focus

1. Doble clic en «Ejecutar plan», o dos tramos a la vez: la tarea avanza una sola vez (Task 7).
2. El planificador devuelve JSON inválido o más de 10 preguntas: se recorta a 10, o se pasa a modo básico (Task 4).
3. OmniRoute cae a mitad de una tarea: la tarea sigue en modo básico y no repite pasos ya hechos (Task 7).
4. El chat modifica la cotización que está abierta con cambios sin guardar: no se pisan los cambios locales (Task 14).
5. `actualizar_proyecto` con solo el avance: el estado actual del proyecto no se reinicia (Task 12).

## Estructura de archivos

| Archivo                                                                     | Responsabilidad                                        |
| --------------------------------------------------------------------------- | ------------------------------------------------------ |
| `backend/src/agent/orq/gateway.ts`                                          | Llamar a OmniRoute por rol, sin degradación silenciosa |
| `backend/src/agent/orq/budget.ts`                                           | Precios, costo y topes                                 |
| `backend/src/agent/orq/planner.ts`                                          | Clasificar, preguntar y planificar                     |
| `backend/src/agent/orq/runStore.ts`                                         | Estado de tareas y arriendo de tramos                  |
| `backend/src/agent/orq/runner.ts`                                           | Ejecutar un tramo                                      |
| `backend/src/agent/orq/review.ts`                                           | Revisor y control de calidad                           |
| `backend/src/api/agentRuns.ts`                                              | Rutas `/api/chatbot/runs`                              |
| `backend/src/agent/tools/{lineas,estado,pantalla,consultas,modulos}Tool.ts` | Herramientas nuevas                                    |
| `frontend/src/components/PlanCard.tsx`, `RunProgress.tsx`                   | Tarjeta de preguntas y avance                          |
| `frontend/src/stores/runStore.ts`                                           | Seguimiento de la tarea activa                         |

---

## Fase 0 — Requisitos previos

### Task 0: Accesos y seguridad (con el usuario)

**Files:** Modify: `backend/.env.example` (línea 72) · Create: `docs/ORQUESTACION.md`

- [ ] **Step 1:** El usuario rota la clave de OmniRoute expuesta y cambia la clave del panel (hoy `CHANGEME`).
- [ ] **Step 2:** Reemplazar la línea 72 por `# OMNIROUTE_API_KEY=sk-tu-clave`. Verificar: `git grep -nE "sk-[0-9a-f]{16}"` no devuelve nada.
- [ ] **Step 3:** El usuario carga en OmniRoute la clave de API de Anthropic. Verificar que `GET /v1/models` liste ids `anthropic/…` para Opus 5.5 y Haiku 5.5, y anotar los ids exactos.
- [ ] **Step 4:** El usuario crea el túnel con nombre. En la configuración de `cloudflared`: `ingress` con `hostname` propio, `path: ^/v1/`, `service: http://127.0.0.1:20128`, y regla final `http_status:404`.
- [ ] **Step 5:** Verificar desde fuera: `/v1/models` sin clave da 401; con clave 200; `/dashboard` da 404.
- [ ] **Step 6:** Prueba real de una llamada por modelo, con `tools` y con razonamiento (`reasoning_effort`). Anotar en `docs/ORQUESTACION.md` el formato que acepta cada uno, los ids y los precios por millón de tokens. Si `tools` o el razonamiento no funcionan por esta vía, detenerse y revisar el diseño.
- [ ] **Step 7:** Commit `docs(orq): requisitos de la orquestación y clave de ejemplo`.

---

## Fase 1 — Pasarela, modo básico y topes

### Task 1: Configuración y pasarela

**Files:** Modify: `backend/src/config/env.ts`, `backend/.env.example` · Create: `backend/src/agent/orq/gateway.ts`, `backend/src/agent/orq/__tests__/gateway.test.ts`

**Interfaces — Produces:**

- env: `ORQ_ENABLED` (boolean, false), `ORQ_GATEWAY_URL`, `ORQ_GATEWAY_KEY`, `ORQ_INTERNAL_SECRET` (opcionales), `ORQ_MODEL_PLANNER`, `ORQ_MODEL_EXECUTOR`, `ORQ_MODEL_REVIEWER` (`gemini/gemini-pro-latest`), `ORQ_MODEL_QA` (los de Claude con el id anotado en Task 0), `ORQ_MAX_STEPS`, `ORQ_MAX_TASK_USD`, `ORQ_MAX_MONTH_USD`.
- `type Role = 'planner' | 'executor' | 'reviewer' | 'qa'`
- `callRole(role: Role, input: { system: string; contents: GeminiContent[]; tools?: FunctionDeclaration[]; json?: boolean; timeoutMs?: number }): Promise<LlmToolTurn & { model: string }>`
- `class GatewayDownError extends Error`

La conversión Gemini ↔ OpenAI ya existe dentro de `callLlmWithTools` (`services/llm.ts`). Extraerla ahí como `toOpenAiMessages(system, contents)` y `fromOpenAiResponse(data)` exportadas, y reutilizarlas.

- [ ] **Step 1: Pruebas** (con `fetch` simulado):
  - `usa el modelo del rol`: el cuerpo enviado tiene `model === env.ORQ_MODEL_PLANNER`.
  - `aplica scrubPii a todos los textos`: con `76.123.456-7` en el mensaje y en un `functionResponse`, el cuerpo no lo contiene.
  - `lanza GatewayDownError ante red caída, 5xx, 429 o timeout`, y no llama a `generativelanguage.googleapis.com`.
- [ ] **Step 2:** `npm test -- gateway` en `backend/` → FAIL.
- [ ] **Step 3:** Implementar. `timeoutMs` por defecto 90000.
- [ ] **Step 4:** `npm test -- gateway llm agent` → PASS.
- [ ] **Step 5:** Commit `feat(orq): pasarela por rol a OmniRoute`.

### Task 2: Migración, costo y topes

**Files:** Create: `backend/src/db/migrations/1700000029000_0029-agent-orquestado.js`, `backend/src/agent/orq/budget.ts`, `__tests__/budget.test.ts`

**Interfaces — Produces:**

- Columnas nuevas en `agent_runs`: `phase TEXT`, `plan JSONB`, `questions JSONB`, `answers JSONB`, `state JSONB`, `result JSONB`, `cost_usd NUMERIC(10,4) NOT NULL DEFAULT 0`, `task_cap_usd NUMERIC(10,4)`, `step_cap INT`, `lease_until TIMESTAMPTZ`, `review_retries INT NOT NULL DEFAULT 0`. `agent_steps`: `model TEXT`, `cost_usd NUMERIC(10,4)`.
- `status` CHECK ampliado: `planning, waiting_answers, queued, running, needs_input, done, budget_exhausted, error, cancelled`.
- `costUsd(model: string, tokensIn: number, tokensOut: number): number` (modelo desconocido → el precio más caro de la tabla, nunca 0).
- `monthSpendUsd(pool, now?: Date): Promise<number>` (suma `agent_runs.cost_usd` del mes en curso, zona `America/Santiago`).
- `monthStatus(spent: number): 'ok' | 'aviso' | 'agotado'`

- [ ] **Step 1: Pruebas:** `monthStatus(23.99)==='ok'`, `(24)==='aviso'`, `(30)==='agotado'`; `costUsd('desconocido',1000,1000) > 0`.
- [ ] **Step 2:** `npm test -- budget` → FAIL.
- [ ] **Step 3:** Escribir migración (con `down`) y `budget.ts`.
- [ ] **Step 4:** `npm test -- budget` → PASS. Aplicar `npm run migrate:up` solo contra una base de desarrollo.
- [ ] **Step 5:** Commit `feat(orq): estado de tareas y topes de gasto`.

### Task 3: Selección de modo

**Files:** Create: `backend/src/agent/orq/mode.ts`, `__tests__/mode.test.ts` · Modify: `backend/src/api/chatbot.ts` (rama `isAgentMode`, ~línea 403)

**Interfaces — Produces:** `resolveMode(pool): Promise<{ mode: 'orq' | 'basico' | 'actual'; aviso?: string }>`. La respuesta de `POST /api/chatbot` gana `modo` y `aviso`.

- [ ] **Step 1: Pruebas:** apagado → `actual`; encendido sin `ORQ_GATEWAY_URL` o mes `agotado` → `basico` con aviso `Modo básico: sin planificador ni revisión`; mes `aviso` → `orq` con aviso `Has usado el 80 % del presupuesto mensual del asistente`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar; en `basico` llamar `runAgentLoop` como hoy, y ante `GatewayDownError` caer a `basico`.
- [ ] **Step 4:** `npm test -- mode chatbot` → PASS. **Step 5:** Commit `feat(orq): modo básico de respaldo`.

---

## Fase 2 — Planificador y tarjeta de preguntas

### Task 4: Planificador

**Files:** Create: `backend/src/agent/orq/planner.ts`, `__tests__/planner.test.ts`

**Interfaces:**

- Consumes: `callRole` (Task 1), `ToolRegistry.toFunctionDeclarations(role)`.
- Produces:
  - `interface Pregunta { id: string; texto: string; opciones: string[] }`
  - `type Plan = { tipo: 'directa' } | { tipo: 'plan'; resumen: string; pasos: string[]; preguntas: Pregunta[] }`
  - `planTask(ctx: AgentContext, answers?: Record<string, string>): Promise<Plan & { model: string; tokensIn: number; tokensOut: number }>`

El planificador recibe los nombres y descripciones de las herramientas como texto, no puede ejecutarlas, y responde solo JSON validado con Zod. El prompt le exige: preguntar solo lo que no se pueda averiguar con una herramienta de lectura; opciones concretas; nunca repetir una respuesta ya dada. Con `answers`, `preguntas` siempre queda vacío.

- [ ] **Step 1: Pruebas:** `devuelve directa para una consulta simple`; `recorta a 10 preguntas` (el modelo manda 14 → 10); `con answers no vuelve a preguntar`; `JSON inválido dos veces lanza GatewayDownError` (un reintento).
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** PASS. **Step 5:** Commit `feat(orq): planificador con preguntas`.

### Task 5: Almacén de tareas y rutas

**Files:** Create: `backend/src/agent/orq/runStore.ts`, `backend/src/api/agentRuns.ts`, `backend/src/schemas/agentRuns.ts`, `backend/src/api/__tests__/agentRuns.test.ts` · Modify: `backend/src/app.ts` (montar en `/api/chatbot/runs`, **antes** de `/api/chatbot`), `backend/src/api/chatbot.ts`

**Interfaces — Produces:**

- `createRun(pool, input): Promise<RunView>`, `getRun(pool, id, userId): Promise<RunView | null>`, `setAnswers(pool, id, userId, answers): Promise<boolean>`, `cancelRun(pool, id, userId): Promise<boolean>`
- `interface RunView { id: string; status: RunStatus; plan?: Plan; pasos: string[]; reply?: string; aviso?: string; acciones_pendientes?: PendingActionRef[]; ui_actions?: UiAction[]; cost_usd: number; updated_at: string }`
- `type UiAction = { type: 'abrir'; page: string; id?: string } | { type: 'pdf'; quotationId: string }`
- `GET /:id`, `POST /:id/answers` `{answers: Record<string,string>}`, `POST /:id/continue` (suma un tope), `POST /:id/cancel`
- `POST /api/chatbot` en modo `orq`: `directa` → respuesta como hoy; `plan` → `202 { run }` con `status` `waiting_answers` o `queued`.

- [ ] **Step 1: Pruebas:** tarea ajena → 404 en las cuatro rutas; responder preguntas pasa a `queued` y un segundo envío da 409; respuesta de más de 500 caracteres se recorta; `plan` sin preguntas nace `queued`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar con `authMiddleware` y `validate`; las transiciones usan `UPDATE … WHERE status = <esperado>`.
- [ ] **Step 4:** `npm test -- agentRuns chatbot` → PASS. **Step 5:** Commit `feat(orq): tareas y sus rutas`.

### Task 6: Tarjeta de preguntas

**Files:** Create: `frontend/src/components/PlanCard.tsx`, `frontend/src/stores/runStore.ts`, `frontend/src/components/__tests__/PlanCard.test.tsx` · Modify: `frontend/src/api/api.ts`, `frontend/src/stores/chatStore.ts`, `frontend/src/components/ChatPanel.tsx`, `frontend/src/styles/ChatPanel.css`

**Interfaces:**

- Consumes: `RunView` (Task 5).
- Produces: `api.getRun(id)`, `api.answerRun(id, answers)`, `api.continueRun(id)`, `api.cancelRun(id)`; `<PlanCard run={RunView} busy={boolean} onSubmit={(a: Record<string,string>) => void} onCancel={() => void} />`; `watchRun(id: string): void`.

- [ ] **Step 1: Pruebas:** muestra resumen, pasos y cada pregunta con sus opciones y «Otro»; «Ejecutar plan» deshabilitado hasta responder todas; un doble clic llama `onSubmit` una vez.
- [ ] **Step 2:** `npm test -- PlanCard` en `frontend/` → FAIL. **Step 3:** Implementar. El modo agente queda activado por defecto cuando la respuesta trae `modo: 'orq'` o `'basico'` y el usuario no ha elegido otro; mostrar `aviso`.
- [ ] **Step 4:** `npm test -- PlanCard chatStore` y `npm run build` → PASS (incluye el presupuesto de tamaño). **Step 5:** Commit `feat(chat): tarjeta de preguntas y plan`.

---

## Fase 3 — Segundo plano

### Task 7: Ejecutor por tramos

**Files:** Create: `backend/src/agent/orq/runner.ts`, `__tests__/runner.test.ts` · Modify: `backend/src/agent/loop.ts` (extraer `executeToolCall`), `runStore.ts`

**Interfaces:**

- Consumes: `callRole`, `planTask`, `costUsd`, `runStore`.
- Produces:
  - `executeToolCall(call, ctx, registry): Promise<{ result: AgentToolResult; error?: string; pending?: PendingActionRef }>` (exportada desde `loop.ts`, con las mismas reglas de rol y escritura; `runAgentLoop` la usa)
  - `claimSegment(pool, runId): Promise<RunState | null>` (arriendo de 270 s con `UPDATE … WHERE status IN ('queued','running') AND (lease_until IS NULL OR lease_until < NOW())`)
  - `runSegment(pool, runId, opts?: { budgetMs?: number }): Promise<'continua' | 'terminada' | 'ocupada'>`
- `state` guarda `contents`, número de paso, notas, acciones pendientes y `ui_actions`; se persiste después de cada paso. El `userRole` se relee de `users` en cada tramo.

- [ ] **Step 1: Pruebas:**
  - `dos tramos a la vez: solo uno ejecuta` (el segundo devuelve `ocupada`).
  - `al agotar budgetMs guarda y devuelve continua`; el tramo siguiente no repite herramientas.
  - `al llegar a 20 pasos o US$1 queda budget_exhausted`; `continue` suma otro tope.
  - `GatewayDownError a mitad sigue con Gemini directo`, mismo historial, con aviso de modo básico.
  - `cancelar detiene antes del paso siguiente`.
  - `si el mes llega a US$30 a mitad de la tarea, el resto corre en modo básico`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `npm test -- runner agent pendingActions goldenSet` → PASS. **Step 5:** Commit `feat(orq): ejecución por tramos`.

### Task 8: Encadenado y avance en vivo

**Files:** Create: `backend/src/agent/orq/chain.ts`, `__tests__/chain.test.ts`, `frontend/src/components/RunProgress.tsx` · Modify: `backend/src/api/agentRuns.ts`, `vercel.json` (`maxDuration: 300`), `backend/package.json`, `package.json`, `frontend/src/stores/runStore.ts`, `ChatPanel.tsx`

**Interfaces — Produces:** `kickRun(runId): void` (usa `waitUntil`; llama `POST /api/chatbot/runs/:id/segment` con cabecera `x-orq-secret`; fuera de Vercel ejecuta `runSegment` en el mismo proceso). `/segment` no usa sesión: exige el secreto comparado en tiempo constante y va fuera de `apiLimiter`.

- [ ] **Step 1: Pruebas:** `/segment` sin secreto o con secreto errado → 401; `continua` vuelve a llamar `kickRun`; `GET /:id` de una tarea `running` con arriendo vencido llama `kickRun` una vez.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. El frontend consulta cada 2 s mientras la tarea está activa (aunque el panel esté cerrado), se detiene en estados finales, y guarda el id activo en `localStorage` para retomarlo al volver. `RunProgress` muestra los pasos, el costo y los botones «Cancelar» y, si corresponde, «Continuar».
- [ ] **Step 4:** Pruebas de ambos proyectos y `npm run build` → PASS. **Step 5:** Commit `feat(orq): tareas en segundo plano con avance`.

---

## Fase 4 — Revisión

### Task 9: Revisor y control de calidad

**Files:** Create: `backend/src/agent/orq/review.ts`, `__tests__/review.test.ts` · Modify: `runner.ts`

**Interfaces — Produces:**

- `needsReview(draft: { reply: string; pending: PendingActionRef[] }): boolean` — verdadero con alguna escritura propuesta, o si el texto tiene `$ 1`, `UF 1`, `CLP` o una cantidad con unidad.
- `review(role: 'reviewer' | 'qa', input: { instruction: string; evidence: unknown[]; reply: string; pending: Array<{ tool: string; args: unknown; summary: string }> }): Promise<{ ok: boolean; observaciones: string[] }>`

`evidence` son las salidas de las herramientas. Mientras no pasen las dos revisiones, las acciones pendientes no se muestran al usuario. Al publicarlas, `expires_at` se renueva a 15 minutos desde ese momento (caso de prueba: una revisión que tarda 20 minutos no entrega propuestas vencidas).

- [ ] **Step 1: Pruebas:** consulta sin montos no llama a revisores; orden revisor → QA; primer rechazo devuelve las observaciones al ejecutor y borra las propuestas anteriores (`status='cancelled'`); segundo rechazo termina con las observaciones en `reply` y sin propuestas; si el revisor no responde, la respuesta sale con el aviso `Sin revisión: verifica los montos`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. **Step 4:** `npm test -- review runner` → PASS. **Step 5:** Commit `feat(orq): revisión de Gemini y control de calidad de Opus`.

---

## Fase 5 — Acciones y pantallas

Cada herramienta implementa `AgentTool` (`agent/types.ts`), se registra en `registry.ts`, y sus escrituras definen `describe` y `prepare`.

### Task 10: Líneas y versiones de cotización

**Files:** Create: `backend/src/agent/tools/lineasTool.ts`, `__tests__/lineasTool.test.ts`

**Interfaces:** Consumes: `applyQuotationUpdate`, `applyQuotationImport`, `fullQuotation` (`api/quotations.ts`). Produces: `editarLineasTool` (args `{ quotation_id?, quitar?: string[], cambiar?: Array<{ linea_id: string; cantidad?: number; dias?: number; precio_unitario?: number; descripcion?: string }> }`), `versionarCotizacionTool` (args `{ quotation_id? }`). `ver_cotizacion` pasa a incluir `linea_id` en cada ítem.

- [ ] **Step 1: Pruebas:** quita y cambia solo las líneas pedidas y conserva categorías y términos; `linea_id` inexistente falla en `prepare`; bloqueada (`LOCKED_STATUSES`) y rol no admin → 403; versionar crea una copia en borrador sin tocar el original, con el correlativo que sigue la regla de `generateVersionCorrelative` del frontend.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar. `prepare` fija `version` para el bloqueo optimista.
- [ ] **Step 4:** `npm test -- lineasTool agent` → PASS. **Step 5:** Commit `feat(agente): editar líneas y versionar`.

### Task 11: Estado de cotizaciones y facturas

**Files:** Create: `backend/src/services/quotationStatus.ts`, `backend/src/services/invoiceStatus.ts`, `backend/src/agent/tools/estadoTool.ts`, `__tests__/estadoTool.test.ts` · Modify: `api/quotations.ts` (`updateStatus`), `api/invoices.ts` (`updateStatus`)

**Interfaces — Produces:** `applyQuotationStatus(pool, id, { status, oper_state }): Promise<Row | null>` (incluye la creación automática del proyecto al adjudicar), `applyInvoiceStatus(pool, id, { status, is_factored }): Promise<Row | null>`, `cambiarEstadoCotizacionTool`, `cambiarEstadoFacturaTool` (ambas `roles: ['admin','manager']`; valores validados con `quotationStatusSchema` e `invoiceStatusSchema`).

- [ ] **Step 1: Pruebas:** rol `commercial` no ve ni ejecuta las herramientas; adjudicar crea un solo proyecto; adjudicar una mantención no crea proyecto; estado inválido falla en `prepare`.
- [ ] **Step 2:** FAIL. **Step 3:** Mover la lógica a los servicios sin cambiarla. **Step 4:** `npm test -- estadoTool quotations-status invoice` → PASS. **Step 5:** Commit `feat(agente): cambiar estados`.

### Task 12: Consultas y proyectos

**Files:** Create: `backend/src/services/dashboardQueries.ts`, `backend/src/services/projectUpdate.ts`, `tools/consultasTool.ts`, `tools/modulosTool.ts`, `__tests__/consultas.test.ts` · Modify: `api/dashboard.ts`, `api/projects.ts`

**Interfaces — Produces:** `consultarKpisTool` (args `{ vista: 'kpis'|'cartera'|'antiguedad'|'margen'|'clientes' }`), `consultarMantencionesTool`, `consultarProyectosTool`, `consultarFacturasTool` (args `{ cliente?, estado?, limite? }`, máximo 20 filas), `actualizarProyectoTool` (args `{ project_id, status?, progress_pct? }`), `applyProjectUpdate(pool, id, patch): Promise<Row | null>`.

- [ ] **Step 1: Pruebas:** salidas sin RUT, correo ni teléfono; máximo 20 filas y avisa cuántas quedaron fuera; `actualizar solo el avance conserva el estado actual`; `progress_pct` fuera de 0–100 falla.
- [ ] **Step 2:** FAIL. **Step 3:** Mover las consultas de `dashboard.ts` a funciones y reutilizarlas; `applyProjectUpdate` lee el estado actual cuando no se envía.
- [ ] **Step 4:** `npm test -- consultas projects` → PASS. **Step 5:** Commit `feat(agente): consultas y proyectos`.

### Task 13: Acciones de pantalla

**Files:** Create: `tools/pantallaTool.ts`, `__tests__/pantallaTool.test.ts`, `frontend/src/stores/uiActionsStore.ts`, su prueba · Modify: `agent/types.ts` (`AgentToolResult.uiAction?: UiAction`), `runner.ts`, `loop.ts`, `frontend/src/App.tsx`, `pages/Quotations.tsx`, `pages/Maintenance.tsx`

**Interfaces — Produces:** `abrirPantallaTool` (args `{ pagina: Page; correlativo?: string }`), `generarPdfTool` (args `{ correlativo?: string }`), `useUiActions.push(action)`, `consume()`.

- [ ] **Step 1: Pruebas:** correlativo inexistente da error y ninguna acción; mantención abre `maintenance`; `App` cambia de página y deja `activeId`; con cambios sin guardar en otra cotización, pide confirmación antes de cambiar.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar; el PDF reutiliza `downloadPdfFromElement` en la pestaña de documento de la página.
- [ ] **Step 4:** Pruebas y `npm run build` → PASS. **Step 5:** Commit `feat(agente): navegar y generar PDF`.

### Task 14: Actualizar las pantallas

**Files:** Modify: `frontend/src/stores/maestro-store.ts`, `chatStore.ts`, `runStore.ts`, `projects-store.ts`, `__tests__/maestro-store.test.ts`

**Interfaces — Produces:** `refreshAfterAgent(changed: { quotationId?: string }): Promise<{ omitida?: string }>` en `useMaestro`.

- [ ] **Step 1: Pruebas:** tras confirmar, la cotización nueva aparece en la lista; la abierta sin cambios locales se recarga; la abierta con `unsaved` no se toca y se muestra `Hay cambios sin guardar: recarga la cotización para ver lo que hizo el asistente`; `catalogDirty` conserva el catálogo local.
- [ ] **Step 2:** FAIL. **Step 3:** Implementar y llamarla tras confirmar una acción y al terminar una tarea; recargar proyectos y la página de facturas.
- [ ] **Step 4:** `npm test` y `npm run build` → PASS. **Step 5:** Commit `feat(chat): refrescar la app tras las acciones`.

---

### Task 15: Verificación completa y activación

**Files:** Modify: `docs/ORQUESTACION.md`, `agent/__tests__/goldenSet.test.ts`, `docs/MATRIZ_PERMISOS.md`

- [ ] **Step 1:** Agregar al golden set el caso de éxito de la especificación y un caso con preguntas.
- [ ] **Step 2:** `npm test` y `npm run lint` en `backend/`; `npm test` y `npm run build` en `frontend/` → todo PASS. `graphify update .`
- [ ] **Step 3:** Prueba manual en local con OmniRoute real y base de desarrollo: caso de éxito, apagado de OmniRoute y cierre del navegador a mitad de tarea.
- [ ] **Step 4:** Documentar variables, túnel, topes y cómo apagar (`ORQ_ENABLED=false`).
- [ ] **Step 5:** El usuario carga las variables en Vercel y autoriza el despliegue. Activar `ORQ_ENABLED=true` y correr `scripts/smoke.sh`.
