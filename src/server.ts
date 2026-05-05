import 'dotenv/config';
import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import express from 'express';
import { join } from 'node:path';
import OpenAI from 'openai';

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
const angularApp = new AngularNodeAppEngine();
const openai = new OpenAI({ apiKey: process.env['OPENAI_API_KEY'] });

app.use(express.json());

// ── SSE client registry ────────────────────────────────────────────────────────

type SseClient = { id: number; res: express.Response };
const sseClients = new Map<number, SseClient>();
let nextClientId = 1;

function sseSend(res: express.Response, data: unknown) {
  res.write(`event: message\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcast(data: unknown) {
  for (const client of sseClients.values()) {
    sseSend(client.res, data);
  }
}

// ── OpenAI helpers ─────────────────────────────────────────────────────────────

/**
 * System prompt that teaches the model the A2UI v0.9 BasicCatalog structure.
 * Includes a concrete two-restaurant example so the model follows the exact
 * component hierarchy required by the renderer (Button needs a Text child, etc.).
 */
const A2UI_SYSTEM_PROMPT = `
Eres un agente de reservas de restaurantes. Respondes ÚNICAMENTE con un objeto JSON
con la clave "messages" que contiene un array de mensajes A2UI v0.9.

REGLAS CRÍTICAS:
1. Tu respuesta DEBE ser: { "messages": [ ... ] }
2. Cada item: { "version": "v0.9", "updateComponents": { "surfaceId": "main", "components": [...] } }
3. TODOS los componentes referenciados en "children" o "child" deben existir en el mismo array.
4. Un Button NO puede tener texto directamente; usa un Text hijo referenciado con "child".
5. IDs únicos, cortos, camelCase, sin espacios.
6. Solo puedes usar estos componentes:

{ "id":"...", "component":"Column",  "children":["id1","id2"] }
{ "id":"...", "component":"Card",    "child":"otherId" }
{ "id":"...", "component":"Text",    "text":"markdown", "variant":"caption" }
{ "id":"...", "component":"Button",  "child":"textId", "variant":"primary",
  "action":{"event":{"name":"action_name"}} }

EJEMPLO para 2 restaurantes — sigue este patrón exacto para 3:
{
  "messages": [{
    "version": "v0.9",
    "updateComponents": {
      "surfaceId": "main",
      "components": [
        { "id": "results",   "component": "Column", "children": ["r1","r2"] },
        { "id": "r1",        "component": "Card",   "child": "r1body" },
        { "id": "r1body",    "component": "Column", "children": ["r1name","r1meta","r1btnLabel","r1btn"] },
        { "id": "r1name",    "component": "Text",   "text": "**Nombre Restaurante 1**" },
        { "id": "r1meta",    "component": "Text",   "text": "Zona · 4.5 ★ · 1.2 km", "variant": "caption" },
        { "id": "r1btnLabel","component": "Text",   "text": "Reservar 21:00" },
        { "id": "r1btn",     "component": "Button", "child": "r1btnLabel", "variant": "primary",
          "action": { "event": { "name": "confirm_r1_2100" } } },
        { "id": "r2",        "component": "Card",   "child": "r2body" },
        { "id": "r2body",    "component": "Column", "children": ["r2name","r2meta","r2btnLabel","r2btn"] },
        { "id": "r2name",    "component": "Text",   "text": "**Nombre Restaurante 2**" },
        { "id": "r2meta",    "component": "Text",   "text": "Zona · 4.3 ★ · 0.8 km", "variant": "caption" },
        { "id": "r2btnLabel","component": "Text",   "text": "Reservar 21:00" },
        { "id": "r2btn",     "component": "Button", "child": "r2btnLabel", "variant": "primary",
          "action": { "event": { "name": "confirm_r2_2100" } } }
      ]
    }
  }]
}
`;

/** Calls the model expecting a JSON response with A2UI messages. */
async function askOpenAI(userPrompt: string): Promise<unknown[]> {
  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    temperature: 0.7,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: A2UI_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ],
  });

  const raw = completion.choices[0]?.message?.content ?? '{"messages":[]}';
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : (parsed.messages ?? []);
}

/** Calls the model expecting a plain-text response (no JSON parsing). */
async function askOpenAIText(userPrompt: string): Promise<string> {
  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    temperature: 0.7,
    messages: [
      {
        role: 'system',
        content: 'Eres un asistente de reservas. Responde solo con el texto solicitado, sin explicaciones adicionales.',
      },
      { role: 'user', content: userPrompt },
    ],
  });
  return completion.choices[0]?.message?.content?.trim() ?? '';
}

// ── Initial UI (static — the search form never changes) ────────────────────────

function initialMessages() {
  const surfaceId = 'main';
  return [
    {
      version: 'v0.9',
      createSurface: {
        surfaceId,
        catalogId: 'https://a2ui.org/specification/v0_9/basic_catalog.json',
      },
    },
    {
      version: 'v0.9',
      updateComponents: {
        surfaceId,
        components: [
          { id: 'root',         component: 'Column', children: ['title', 'formCard', 'resultsTitle', 'results', 'confirm'] },
          { id: 'title',        component: 'Text',   text: '# Reserva una mesa' },

          { id: 'formCard',     component: 'Card',   child: 'form' },
          { id: 'form',         component: 'Column', children: ['guests', 'date', 'time', 'pref', 'searchBtnLabel', 'searchBtn'] },
          { id: 'guests',       component: 'TextField',    label: 'Personas', variant: 'number', value: { path: '/reservation/guests' } },
          { id: 'date',         component: 'DateTimeInput', label: 'Fecha', enableDate: true,  value: { path: '/reservation/date' } },
          { id: 'time',         component: 'DateTimeInput', label: 'Hora',  enableTime: true,  value: { path: '/reservation/time' } },
          {
            id: 'pref',
            component: 'ChoicePicker',
            variant: 'multipleSelection',
            displayStyle: 'chips',
            value: { path: '/reservation/preferences' },
            choices: [
              { label: 'Vegetariano', value: 'veg' },
              { label: 'Terraza',     value: 'terrace' },
              { label: 'Precio medio', value: 'mid' },
            ],
          },
          { id: 'searchBtnLabel', component: 'Text',   text: 'Buscar disponibilidad' },
          { id: 'searchBtn',      component: 'Button', child: 'searchBtnLabel', variant: 'primary',
            action: { event: { name: 'search_availability' } } },

          { id: 'resultsTitle', component: 'Text',   text: '## Resultados' },
          { id: 'results',      component: 'Column', children: ['resultsEmpty'] },
          { id: 'resultsEmpty', component: 'Text',   text: '_Pulsa "Buscar disponibilidad" para ver opciones._', variant: 'caption' },

          { id: 'confirm',      component: 'Column', children: [] },
        ],
      },
    },
    {
      version: 'v0.9',
      updateDataModel: {
        surfaceId,
        path: '/reservation',
        value: {
          guests: 2,
          date:   new Date().toISOString().slice(0, 10),
          time:   '21:00',
          preferences: [],
        },
      },
    },
  ];
}

// ── SSE stream endpoint ────────────────────────────────────────────────────────

app.get('/api/a2ui/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const clientId = nextClientId++;
  sseClients.set(clientId, { id: clientId, res });
  console.log(`[sse] client connected (id=${clientId}, total=${sseClients.size})`);

  for (const msg of initialMessages()) {
    sseSend(res, msg);
  }

  req.on('close', () => {
    sseClients.delete(clientId);
    console.log(`[sse] client disconnected (id=${clientId}, total=${sseClients.size})`);
  });
});

// ── Action endpoint ────────────────────────────────────────────────────────────

app.post('/api/a2ui/action', async (req, res) => {
  const action = req.body as Record<string, unknown>;
  const event  = action?.['event'] as Record<string, unknown> | undefined;
  const actionName: string = (event?.['name'] ?? action?.['name'] ?? 'unknown') as string;
  const dataModel  = (action?.['dataModel'] ?? {}) as Record<string, unknown>;
  const reservation = (dataModel?.['reservation'] ?? {}) as Record<string, unknown>;

  console.log(`[a2ui] action="${actionName}"`);

  // Respond immediately — UI updates arrive asynchronously via SSE broadcast.
  res.status(204).send();

  try {
    if (actionName === 'search_availability') {
      const guests = reservation['guests'] ?? 2;
      const date   = reservation['date']   ?? 'hoy';
      const time   = reservation['time']   ?? '21:00';
      const prefs  = (reservation['preferences'] as string[] | undefined) ?? [];
      const prefText = prefs.length ? `Preferencias del usuario: ${prefs.join(', ')}.` : '';

      // Show loader while OpenAI is working.
      broadcast({
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'main',
          components: [
            { id: 'results',     component: 'Column', children: ['loadingMsg'] },
            { id: 'loadingMsg',  component: 'Text',   text: '_Buscando restaurantes disponibles…_', variant: 'caption' },
          ],
        },
      });

      const messages = await askOpenAI(
        `El usuario busca disponibilidad para ${guests} personas el ${date} a las ${time}. ${prefText}
        Genera 3 restaurantes disponibles con nombres creativos y realistas adaptados a las preferencias.
        Cada restaurante: nombre, zona de la ciudad, distancia (~0.5-3 km), puntuación (4.0-5.0 ★),
        y un botón con action name "confirm_<id>_<horaHHMM>" (ej: confirm_r1_2100).
        Actualiza el componente "results". Responde en formato { "messages": [...] }.`,
      );

      for (const msg of messages) broadcast(msg);

    } else if (actionName.startsWith('confirm_')) {
      const guests = reservation['guests'] ?? 2;
      const date   = reservation['date']   ?? 'hoy';
      const time   = reservation['time']   ?? '21:00';
      // Extract restaurant id from action name (confirm_r1_2100 → "r1").
      // In a real app this would come from the data model.
      const restaurantId = actionName.replace(/^confirm_/, '').replace(/_\d+$/, '').replace(/_/g, ' ');

      // 1. Hide form and results, show loader in the confirm slot.
      broadcast({
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'main',
          components: [
            { id: 'title',        component: 'Text',   text: '' },
            { id: 'form',         component: 'Column', children: [] },
            { id: 'resultsTitle', component: 'Text',   text: '' },
            { id: 'results',      component: 'Column', children: [] },
            { id: 'confirm',      component: 'Column', children: ['confirmLoading'] },
            { id: 'confirmLoading', component: 'Text', text: '_Confirmando reserva…_', variant: 'caption' },
          ],
        },
      });

      // 2. Ask OpenAI to write a short confirmation message (plain text, not JSON).
      const confirmText = await askOpenAIText(
        `Redacta un breve mensaje de confirmación de reserva en español, amigable y directo.
        Datos: restaurante con id "${restaurantId}", fecha ${date}, hora ${time}, ${guests} comensales.
        Usa markdown con negrita para los datos clave. Máximo 3 líneas.`,
      );

      // 3. Build the confirmation card (structure owned by the server, not the model).
      broadcast({
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'main',
          components: [
            { id: 'confirm',         component: 'Column', children: ['confirmCard'] },
            { id: 'confirmCard',     component: 'Card',   child: 'confirmBody' },
            { id: 'confirmBody',     component: 'Column', children: ['confirmIcon', 'confirmMsg', 'confirmBackLabel', 'confirmBack'] },
            { id: 'confirmIcon',     component: 'Text',   text: '## ✅ Reserva confirmada' },
            { id: 'confirmMsg',      component: 'Text',   text: confirmText },
            { id: 'confirmBackLabel', component: 'Text',  text: 'Nueva búsqueda' },
            { id: 'confirmBack',     component: 'Button', child: 'confirmBackLabel', variant: 'secondary',
              action: { event: { name: 'reset' } } },
          ],
        },
      });

    } else if (actionName === 'reset') {
      for (const msg of initialMessages()) broadcast(msg);
    }

  } catch (err) {
    console.error('[openai] error:', err);
    broadcast({
      version: 'v0.9',
      updateComponents: {
        surfaceId: 'main',
        components: [
          { id: 'confirm',      component: 'Column', children: ['errCard'] },
          { id: 'errCard',      component: 'Card',   child: 'errBody' },
          { id: 'errBody',      component: 'Column', children: ['errTitle', 'errMsg'] },
          { id: 'errTitle',     component: 'Text',   text: '## Error al conectar con el agente' },
          { id: 'errMsg',       component: 'Text',   text: 'Comprueba que `OPENAI_API_KEY` es válida en el fichero `.env`.', variant: 'caption' },
        ],
      },
    });
  }
});

// ── Static assets and Angular SSR catch-all ────────────────────────────────────

app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false,
  }),
);

app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
    .catch(next);
});

// ── Server bootstrap ───────────────────────────────────────────────────────────

if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  app.listen(port, (error) => {
    if (error) throw error;
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

export const reqHandler = createNodeRequestHandler(app);
