# demo-a2ui-reservas

Demostración práctica del protocolo **A2UI v0.9** con Angular SSR y OpenAI.

El backend actúa como un agente de IA que responde a las acciones del usuario
enviando **mensajes A2UI** por streaming (SSE). El cliente Angular los renderiza
con un catálogo controlado — sin ejecutar código arbitrario del servidor.

> Acompaña al artículo **Generative UI en Angular con A2UI**.

![Demo del flujo de reserva: formulario → resultados generados por IA → confirmación](demo.gif)

---

## Arquitectura

```
Browser (Angular)                   Server (Node / Express)
─────────────────                   ───────────────────────
EventSource  ←── SSE (A2UI msgs) ── GET /api/a2ui/stream
A2uiRendererService                          │
SurfaceComponent                     initialMessages()
                                             │
[user action]                        askOpenAI() ──► OpenAI gpt-4o-mini
     │                                       │
     └── POST /api/a2ui/action ──────► broadcast(A2UI msgs)
                                             │
Browser                          ◄── SSE ───┘
(UI se actualiza)
```

**Flujo de reserva:**

1. Al conectar → el servidor envía el formulario de búsqueda como mensajes A2UI.
2. El usuario rellena el formulario y pulsa **Buscar disponibilidad** → acción `search_availability`.
3. El servidor llama a OpenAI con el contexto del formulario; el modelo devuelve JSON A2UI con 3 restaurantes.
4. El usuario elige un restaurante → acción `confirm_<id>_<hora>`.
5. El servidor pide a OpenAI el texto de confirmación (Markdown) y construye la tarjeta A2UI.

---

## Requisitos

- Node.js 18 o superior
- Una API key de [OpenAI](https://platform.openai.com/api-keys)

## Instalación

```bash
cd demo-a2ui-reservas

# Dependencias
npm install

# Configura tu API key
cp .env.example .env
# Edita .env y añade tu OPENAI_API_KEY
```

## Ejecutar en desarrollo

```bash
npm start
```

Abre `http://localhost:4200` en el navegador.

## Build de producción

```bash
npm run build
node dist/demo-a2ui-reservas/server/server.mjs
```

---

## Estructura relevante

```
src/
├── server.ts          # Express + SSE + lógica del agente (OpenAI)
└── app/
    ├── app.ts         # Componente raíz: EventSource → A2uiRendererService
    ├── app.html       # Template: barra de estado + <a2ui-v09-surface>
    ├── app.css        # Estilos mínimos (tema oscuro + variables A2UI)
    └── app.config.ts  # DI: A2UI_RENDERER_CONFIG + actionHandler
```

### Puntos de extensión

| Qué cambiar | Dónde |
|---|---|
| Formulario inicial (campos, opciones) | `src/server.ts` → `initialMessages()` |
| Prompt de búsqueda de restaurantes | `src/server.ts` → bloque `search_availability` |
| Prompt de confirmación | `src/server.ts` → bloque `confirm_*` |
| Modelo de OpenAI / temperatura | `src/server.ts` → `askOpenAI()` / `askOpenAIText()` |
| Estilos del catálogo A2UI | `src/app/app.css` → variables CSS `--a2ui-*` |

---

## Variables de entorno

| Variable | Descripción |
|---|---|
| `OPENAI_API_KEY` | API key de OpenAI (**requerida**) |
| `PORT` | Puerto del servidor (por defecto `4000` en producción) |

---

## Tecnologías

- [Angular 21](https://angular.dev) con SSR (`@angular/ssr`)
- [A2UI v0.9](https://a2ui.org) — `@a2ui/angular`, `@a2ui/web_core`
- [OpenAI Node SDK](https://github.com/openai/openai-node) — modelo `gpt-4o-mini`
- [Express](https://expressjs.com) — servidor HTTP + SSE
