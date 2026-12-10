# Asistente orquestado

Diseño completo: `docs/superpowers/specs/2026-12-09-agente-orquestado-design.md`.

## Cómo funciona

1. El **planificador** (Opus) decide si la instrucción es una consulta directa o una tarea. Si faltan
   datos, hace hasta 10 preguntas y vuelve a planificar con las respuestas.
2. El **ejecutor** (Haiku) usa las herramientas. La tarea corre en el servidor por tramos de 240 s.
3. El **revisor** (Gemini) y el **control de calidad** (Opus) revisan antes de proponer un cambio o
   mostrar montos o cantidades.
4. Todo cambio queda propuesto: solo se ejecuta cuando la persona lo confirma.

Si OmniRoute no responde, contesta Gemini en **modo básico** (sin planificador ni revisión).

## Antes de activar (lo hace el administrador)

- [ ] Rotar la clave de OmniRoute que estuvo publicada en `backend/.env.example` y crear una nueva.
- [ ] Cambiar la contraseña del panel de OmniRoute (no dejar `CHANGEME`).
- [ ] Cargar en OmniRoute una **API key de Anthropic**. El login OAuth del plan de Claude nunca debe
      pasar por OmniRoute.
- [ ] Verificar en OmniRoute los ids de modelo, el uso de herramientas, `reasoning_effort` y los precios
      (la tabla de `backend/src/agent/orq/budget.ts` es una estimación).
- [ ] Crear el túnel de Cloudflare publicando **solo** `^/v1/` (nunca `/dashboard` ni `/api`).

**Migración `0029-agent-orquestado`:** se aplica sola contra producción al fusionar en `master` (job
`migrate-production` de CI). Solo agrega columnas y estados. Conviene probarla antes en una rama de
Neon, porque la base la comparte el bot de Subcontrataley. No activar `ORQ_ENABLED` hasta que ese
job haya terminado bien.

## Variables

| Variable                                             | Uso                                                   | Por defecto        |
| ---------------------------------------------------- | ----------------------------------------------------- | ------------------ |
| `ORQ_ENABLED`                                        | Enciende la orquestación                              | `false`            |
| `ORQ_GATEWAY_URL` / `ORQ_GATEWAY_KEY`                | URL `…/v1` del túnel y su clave                       | —                  |
| `ORQ_INTERNAL_SECRET`                                | Autoriza el encadenado entre tramos (largo y al azar) | —                  |
| `ORQ_MODEL_PLANNER` / `EXECUTOR` / `REVIEWER` / `QA` | Modelo de cada rol                                    | ver `.env.example` |
| `ORQ_MAX_STEPS`                                      | Pasos por tarea                                       | `20`               |
| `ORQ_MAX_TASK_USD`                                   | Tope por tarea                                        | `1`                |
| `ORQ_MAX_MONTH_USD`                                  | Tope mensual (avisa al 80 %; agotado = modo básico)   | `30`               |

## Apagar

`ORQ_ENABLED=false` y volver a desplegar: el chat queda como antes.

## Probar

Con base de desarrollo y OmniRoute real: una cotización con datos faltantes (debe preguntar), apagar
OmniRoute a mitad (debe seguir en modo básico) y cerrar el navegador a mitad (debe retomar al volver).
Después del despliegue, correr `scripts/smoke.sh`.

Vercel necesita `maxDuration` 300 (ya está en `vercel.json`).
