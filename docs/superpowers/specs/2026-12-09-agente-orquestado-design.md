# Agente orquestado del Maestro Comercial — especificación

Estado: diseño aprobado el 2026-12-09. Esta especificación pendiente de revisión.

## 1. Objetivo

El chatbot del Maestro Comercial razona antes de actuar, pregunta lo que le falta (hasta 10 preguntas), ejecuta tareas de varios pasos dentro de la app y revisa sus números antes de mostrarlos, repartiendo el trabajo entre varias IA a través de OmniRoute.

**Éxito:** una instrucción como «actualiza la cotización de Climatemp, quita los viáticos, pásala a Enviada y ábrela» termina con las preguntas necesarias, una propuesta revisada, la confirmación del usuario y la pantalla actualizada sin recargar.

## 2. Situación actual

- `backend/src/agent/loop.ts` ejecuta un bucle de herramientas (5 pasos, 40 s, un modelo).
- Las escrituras quedan en `agent_pending_actions` hasta que el usuario confirma.
- El agente está apagado por defecto (`AGENT_MODE=false`, `agentMode: false` en `chatStore.ts`).
- Lo que el chat cambia no se refleja en `useMaestro` hasta recargar.
- `callLlmWithTools` degrada en silencio a Gemini directo si falla OmniRoute.

## 3. Roles de IA

| Rol                | Variable             | Modelo previsto                    | Cuándo actúa                                                  |
| ------------------ | -------------------- | ---------------------------------- | ------------------------------------------------------------- |
| Planificador       | `ORQ_MODEL_PLANNER`  | Claude Opus 5.5, razonamiento alto | Una vez por tarea, y otra tras responder las preguntas        |
| Ejecutor           | `ORQ_MODEL_EXECUTOR` | Claude Haiku 5.5                   | Cada paso de herramientas                                     |
| Revisor            | `ORQ_MODEL_REVIEWER` | `gemini/gemini-pro-latest`         | Antes de proponer una escritura o mostrar montos o cantidades |
| Control de calidad | `ORQ_MODEL_QA`       | Claude Opus 5.5                    | Después del revisor, en los mismos casos                      |

Los identificadores son variables de entorno: cambiar de modelo no requiere código.

### 3.1 Proveedores de Claude

Al 2026-12-09, el OmniRoute local **no tiene un proveedor `anthropic/` con clave de API**. Claude aparece solo mediante proveedores de suscripción (`agy/`, `antigravity/`, `cu/`, `gh/`).

- Producción usa un proveedor con **clave de API de Anthropic** (se paga por uso). Hay que cargarla en OmniRoute antes de la Fase 1.
- Las suscripciones personales no se usan para atender la app de producción: pueden incumplir los términos del proveedor y quedar suspendidas.
- El login OAuth del plan de Claude no pasa por OmniRoute (regla del usuario).

## 4. Conexión con OmniRoute

- La app en Vercel llega a OmniRoute por un **túnel de Cloudflare con nombre** (requiere un dominio administrado en Cloudflare). Un túnel rápido cambia de dirección en cada arranque y no sirve.
- El túnel publica **solo `/v1/*`**. El panel de administración no se expone, y su clave inicial se cambia antes de abrir el túnel.
- La app se autentica con `ORQ_GATEWAY_KEY`, una clave de OmniRoute creada solo para producción.
- Cloudflare corta una respuesta sin datos a los 100 s: cada llamada tiene un máximo de 90 s.
- Las claves de Anthropic y Gemini de la orquestación viven en OmniRoute. Vercel conserva `GEMINI_API_KEY` para el modo básico.

### 4.1 Modo básico

Se activa si OmniRoute no responde o si se agota el tope mensual. Usa el bucle actual con Gemini directo, sin preguntas planificadas ni revisión. Las escrituras siguen pidiendo confirmación. El chat lo avisa: «Modo básico: sin planificador ni revisión».

## 5. Flujo de una tarea

1. **Clasificación.** El planificador responde `directa` o `plan`. Una consulta simple se contesta en la misma petición.
2. **Preguntas.** Si faltan datos, devuelve de 1 a 10 preguntas con opciones. La app muestra una tarjeta con el plan, las preguntas, un campo «otro» y el botón «Ejecutar plan». Si no falta nada, la tarea se ejecuta sin preguntar.
3. **Ejecución en segundo plano.** El ejecutor avanza por tramos. El estado se guarda en la base después de cada paso. Cada tramo encadena el siguiente desde el servidor, y la tarea continúa aunque se cierre el panel o el navegador. La consulta de estado reanuda un tramo que se haya detenido.
4. **Revisión.** Si hay una escritura o montos, revisan Gemini y después Opus. Un rechazo devuelve la tarea al ejecutor una sola vez. Un segundo rechazo termina la tarea e informa las observaciones.
5. **Confirmación.** Las escrituras quedan pendientes. Al confirmar, la app actualiza sus datos.

Estados de una tarea: `planning`, `waiting_answers`, `queued`, `running`, `needs_input`, `done`, `budget_exhausted`, `error`, `cancelled`.

## 6. Acciones nuevas

| Herramienta                                                           | Tipo               | Roles                        |
| --------------------------------------------------------------------- | ------------------ | ---------------------------- |
| `editar_lineas_cotizacion` (editar y quitar líneas)                   | escritura          | todos los que hoy editan     |
| `versionar_cotizacion`                                                | escritura          | todos los que hoy crean      |
| `cambiar_estado_cotizacion` (cotizaciones y mantenciones)             | escritura          | `admin`, `manager`           |
| `generar_pdf`                                                         | acción de pantalla | todos                        |
| `abrir_pantalla`                                                      | acción de pantalla | todos                        |
| `consultar_kpis` (indicadores, cartera, antigüedad)                   | lectura            | todos                        |
| `consultar_mantenciones`, `consultar_proyectos`, `consultar_facturas` | lectura            | todos                        |
| `actualizar_proyecto` (estado y avance)                               | escritura          | los mismos de la ruta actual |
| `cambiar_estado_factura`                                              | escritura          | `admin`, `manager`           |

Cada herramienta reutiliza la misma función de servicio que la ruta HTTP, con los mismos bloqueos y roles.

## 7. Presupuesto

- **Por tarea:** 20 pasos de herramientas y US$1,00. Al llegar, la tarea se detiene y pide permiso para continuar; cada permiso suma otro tope igual.
- **Mensual:** US$30. Al 80 % avisa en el chat; al 100 % pasa a modo básico.
- Los tres valores son variables de entorno (`ORQ_MAX_STEPS`, `ORQ_MAX_TASK_USD`, `ORQ_MAX_MONTH_USD`).
- El costo se calcula con los tokens informados y una tabla de precios por modelo. Es una estimación, no la factura del proveedor.

## 8. Seguridad y datos

- Todo texto pasa por `scrubPii` antes de salir hacia cualquier proveedor (A-21), incluidos los resultados de las herramientas.
- Solo el dueño de una tarea puede verla, responderla, continuarla o cancelarla.
- La continuación interna entre tramos se autentica con `ORQ_INTERNAL_SECRET`.
- Las tablas nuevas llevan `tenant_id UUID NULL`.
- La clave de OmniRoute presente en `backend/.env.example` se rota y se reemplaza por un texto de ejemplo.

## 9. Configuración y activación

`ORQ_ENABLED=false` por defecto. Con `true`, el chat usa la orquestación y el modo agente queda activado por defecto en la interfaz. Con `false`, todo funciona como hoy.

## 10. Fases

1. Pasarela, modo básico y topes.
2. Planificador y tarjeta de preguntas.
3. Ejecución en segundo plano con avance en vivo.
4. Revisor y control de calidad.
5. Acciones nuevas y actualización de las pantallas.

## 11. Fuera de alcance

Respuesta en streaming, formato Markdown en el chat, adjuntar archivos, historial guardado, clientes y contactos, envío de correos y cambios al catálogo.

## 12. Requisitos previos (los hace el usuario)

1. Clave de API de Anthropic cargada en OmniRoute.
2. Un dominio en Cloudflare para el túnel.
3. Rotar la clave expuesta y cambiar la clave del panel de OmniRoute.
4. Variables nuevas en Vercel.

## 13. Alternativas descartadas

- **Vercel Workflow:** más robusto, pero obliga a pasar el backend a ESM.
- **Trabajador en el PC del usuario:** depende de que el PC esté encendido.
