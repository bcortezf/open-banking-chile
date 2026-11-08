# Open Banking Chile

> Guía completa para cualquier agente de IA. Framework open source de scrapers bancarios para Chile.

---

## 1. 📋 ¿Qué es esto?

**open-banking-chile** es un framework de scrapers para bancos chilenos. Extrae movimientos y saldos bancarios como JSON usando Puppeteer (Chrome headless). Todo corre 100% local en la máquina del usuario — **las credenciales nunca salen de su PC**.

**Stack:** TypeScript + Node.js + Puppeteer + Chromium

**Fork comunitario** del proyecto original open-banking-chile (licencia MIT).

---

## 2. 🏦 Bancos soportados (11)

| ID | Banco |
|----|-------|
| `falabella` | Banco Falabella (cuenta + CMR TC) |
| `bice` | Banco BICE |
| `santander` | Banco Santander |
| `edwards` | Banco Edwards |
| `scotiabank` | Scotiabank Chile |
| `bchile` | Banco de Chile (personas + empresas) |
| `bci` | BCI |
| `itau` | Itaú |
| `bestado` | Banco Estado (CuentaRUT) |
| `cencosud` | Tarjeta Cencosud |
| `bancosecurity` | Banco Security |

---

## 3. ⚡ Setup rápido

```bash
git clone https://github.com/bcortezf/open-banking-chile.git
cd open-banking-chile
npm install && npm run build
cp .env.example .env   # editar con credenciales reales
```

**Requisitos:** Node.js >= 18 + Google Chrome o Chromium.

> 💡 El CLI carga `.env` automáticamente. No necesita `source .env`.

---

## 4. 🚀 Uso

### CLI

```bash
node dist/cli.js --bank falabella --pretty           # Consulta completa
node dist/cli.js --bank falabella --movements | jq . # Solo movimientos
node dist/cli.js --list                               # Listar bancos
node dist/cli.js --help                               # Ayuda completa
```

**Flags disponibles:**

| Flag | Descripción |
|------|-------------|
| `--bank <id>` | Banco a consultar (requerido) |
| `--pretty` | JSON con indentación |
| `--movements` | Solo array de movimientos |
| `--screenshots` | Guarda screenshots en `./screenshots/` |
| `--headful` | Chrome visible (debugging). BancoEstado siempre requiere esto |
| `--owner <T\|A\|B>` | Filtro Titular/Adicional para TC (default: B) |
| `--empresa` | [BCHILE] Portal empresas |
| `--bankQuery <RUT>` | [BCHILE] RUT empresa específica |

### Como librería

```typescript
import { getBank, type BankMovement } from "open-banking-chile";

const bank = getBank("bchile");
const result = await bank!.scrape({
  rut: "12345678-9",
  password: "miclave",
});

if (result.success) {
  // Cuentas
  for (const account of result.accounts ?? []) {
    console.log(`Cuenta: $${account.balance}`);
    for (const mov of account.movements) {
      console.log(`${mov.date} | ${mov.description} | $${mov.amount}`);
    }
  }
  // Tarjetas de crédito
  for (const card of result.creditCards ?? []) {
    console.log(`${card.label}: usado $${card.national?.used}`);
    for (const mov of card.movements ?? []) {
      console.log(`${mov.date} | ${mov.description} [${mov.source}]`);
    }
  }
}
```

### Output típico

```json
{
  "success": true,
  "bank": "bchile",
  "accounts": [
    {
      "balance": 99594,
      "movements": [
        { "date": "24-07-2026", "description": "Pago:uber Trip", "amount": -5153, "balance": 0, "source": "account" }
      ]
    }
  ],
  "creditCards": [
    {
      "label": "Visa Signature ****4585",
      "national": { "used": 2227324, "available": 3872676, "total": 6100000 },
      "movements": [
        { "date": "23-07-2026", "description": "DISNEY PLUS", "amount": -17.14, "source": "credit_card_unbilled", "installments": "01/01" }
      ]
    }
  ]
}
```

### Campos de `BankMovement`

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `date` | string | `dd-mm-yyyy` |
| `description` | string | Descripción del movimiento |
| `amount` | number | Negativo = cargo/gasto, Positivo = abono/ingreso |
| `balance` | number | Saldo después del movimiento |
| `source` | `"account"` \| `"credit_card_unbilled"` \| `"credit_card_billed"` | Origen |
| `owner?` | `"titular"` \| `"adicional"` | Solo TC |
| `installments?` | string | Cuotas formato `"01/06"` |
| `card?` | string | Máscara de tarjeta `"****4585"` |

---

## 5. 🏗️ Arquitectura del proyecto

```
open-banking-chile/
├── src/
│   ├── index.ts          → Registro de bancos (getBank, listBanks)
│   ├── types.ts          → Interfaces (BankScraper, BankMovement, ScrapeResult, ScraperOptions)
│   ├── utils.ts          → Utilidades compartidas (ver sección 6)
│   ├── cli.ts            → Entry point CLI (parsea args, lee .env, ejecuta scraper)
│   └── banks/
│       ├── falabella.ts  → Banco Falabella + CMR
│       ├── bchile.ts     → Banco de Chile (personas + empresas, REST API)
│       ├── bci.ts        → BCI (iframes)
│       ├── bestado.ts    → Banco Estado (headful obligatorio)
│       ├── bice.ts       → Banco BICE
│       ├── cencosud.ts   → Tarjeta Cencosud (hCaptcha ocasional)
│       ├── edwards.ts    → Banco Edwards
│       ├── itau.ts       → Itaú
│       ├── santander.ts  → Banco Santander
│       ├── scotiabank.ts → Scotiabank Chile
│       └── bancosecurity.ts → Banco Security
├── .github/
│   ├── workflows/
│   │   └── ai-pr-review.yml → DeepSeek security CI en cada PR
│   └── scripts/
│       └── ai_review.py     → Análisis estático + IA de seguridad
├── dist/                 → Código compilado (npm run build)
├── .env                  → Credenciales (NO subir a git)
├── .env.example          → Template de credenciales
├── COMMUNITY.md          → Modelo de gobernanza comunitaria
├── CONTRIBUTING.md       → Guía para contribuidores
└── SECURITY.md           → Política de seguridad
```

---

## 6. 🛠️ Utilidades compartidas (`utils.ts`)

Funciones que todos los scrapers pueden y deben usar:

| Función | Propósito |
|---------|-----------|
| `formatRut(rut)` | Formatea RUT: `12345678-9` → `12.345.678-9` |
| `findChrome(path?)` | Busca Chrome/Chromium en el sistema |
| `delay(ms)` | Espera N milisegundos |
| `saveScreenshot(page, name, enabled, log)` | Guarda screenshot si habilitado |
| `closePopups(page)` | Cierra modales y popups genéricos |
| `logout(page, log)` | Cierra sesión buscando botones comunes |
| `parseChileanAmount(text)` | Parsea `$1.234.567` → `1234567` |
| `normalizeDate(raw)` | Normaliza cualquier formato a `dd-mm-yyyy` |
| `normalizeOwner(raw)` | Normaliza a `"titular"` o `"adicional"` |
| `normalizeInstallments(raw)` | Normaliza cuotas: `"1/6"` → `"01/06"` |
| `deduplicateMovements(movements)` | Elimina duplicados por fecha+descripción+monto+source |

---

## 7. 🆕 Cómo agregar un banco nuevo

### Interfaz a implementar

```typescript
import type { BankScraper, ScrapeResult, ScraperOptions } from "../types.js";

const scraper: BankScraper = {
  id: "mi-banco",                    // ID único, lowercase, sin espacios
  name: "Mi Banco Chile",            // Nombre comercial
  url: "https://www.mibanco.cl",     // URL del portal

  async scrape(options: ScraperOptions): Promise<ScrapeResult> {
    // 1. Loguearse en el portal
    // 2. Navegar a movimientos/saldos
    // 3. Extraer datos
    // 4. Devolver ScrapeResult
  },
};

export default scraper;
```

### Flujo recomendado

1. **Correr en modo headful** (`--headful`) para ver el login y navegación
2. **Usar `--screenshots`** para capturar el DOM en cada paso
3. **Analizar el HTML guardado** en `debug/` para identificar selectores
4. **Usar las utilidades** de `utils.ts` siempre que sea posible
5. **Manejar 2FA** — detectarlo y esperar, no intentar bypassear
6. **Probar con cuenta real** antes de abrir el PR

### Consideraciones importantes

- Los bancos chilenos usan **SPAs** (Angular/React) — no confiar en URLs, navegar por clicks
- Muchos tienen **popups post-login** (ofertas, encuestas) — cerrarlos con `closePopups()`
- Algunos requieren **2FA** (Santander, BCI, Itaú, BChile) — el scraper debe esperar la aprobación manual, retornando error claro si expira
- **Delays generosos** (2-4s) entre acciones — los portales bancarios son lentos
- **Selectores con fallback** — los bancos cambian el HTML, usar arrays de selectores
- **User-Agent** de Chrome reciente siempre

---

## 8. ⚠️ Troubleshooting común

| Problema | Causa | Solución |
|----------|-------|----------|
| "Chrome not found" | Puppeteer no encuentra Chrome | Instalar Chrome o `CHROME_PATH=/usr/bin/chromium-browser` |
| 2FA aparece | Banco pide clave dinámica | Aprobarlo manualmente, el scraper espera hasta 180s |
| 0 movimientos | Selector incorrecto o página no cargó | Usar `--screenshots` para ver qué muestra |
| Login falla | RUT o clave incorrectos | Verificar en el navegador manualmente |
| "No se encontró campo RUT" | El banco cambió su login | Revisar HTML con `--screenshots` |
| BancoEstado no funciona | Bloquea headless (TLS fingerprinting) | Usar `xvfb-run` en servidores, o `--headful` en desktop |
| Cencosud pide CAPTCHA | hCaptcha intermitente | Usar `--headful` para resolverlo manualmente |

### BancoEstado + Xvfb

```bash
# En servidores Linux sin GUI:
sudo apt install xvfb
xvfb-run node dist/cli.js --bank bestado --pretty
```

---

## 9. 🤖 Revisión de seguridad en PRs (DeepSeek)

Cada Pull Request es analizado automáticamente por DeepSeek para detectar:

| Amenaza | Ejemplo |
|---------|---------|
| 🔑 Credenciales hardcodeadas | `password="real"`, `api_key=...`, RUTs reales |
| 🐚 Malware / ofuscación | `eval()`, base64 sospechoso, conexiones a IPs externas |
| 🌐 Exfiltración de datos | Envío de datos a servidores no autorizados |
| 🐚 Command injection | `exec()`, `shell=True` |

**La IA no reemplaza pruebas humanas.** Solo es un filtro de seguridad. Los scrapers nuevos requieren 2 revisores con cuenta en ese banco que prueben el código.

---

## 10. 🤝 Modelo comunitario

```
PR abierto
  │
  ▼
🤖 AI Security Review (DeepSeek)
  │  Revisa: credenciales, malware, exfiltración
  │  NO reemplaza pruebas reales
  │
  ▼
👥 Revisión por pares
  │  ┌ Scraper nuevo → 2 revisores con cuenta en ese banco
  │  ┌ Mejora       → 1 revisor con cuenta
  │  ┌ Docs/CI      → 1 revisor
  │
  ▼
✅ Merge por mantenedor
```

- **Contribuidor:** cualquiera que abre un PR
- **Revisor:** miembro que prueba PRs con su cuenta real
- **Mantenedor:** revisor con permisos de merge

---

## 11. 🔒 Reglas de seguridad (importante)

- **NUNCA** incluir credenciales reales en commits
- **NUNCA** enviar datos a servidores externos
- **NUNCA** guardar credenciales en disco (solo env vars)
- **NUNCA** subir `.env` a git (está en `.gitignore`)
- **NUNCA** compartir screenshots con datos bancarios visibles
- Los screenshots de debug se guardan en `./screenshots/` (en `.gitignore`)
- Reportar vulnerabilidades por Issue con tag `security`

---

## 🧪 Tests

### Unitarios (Vitest)

```bash
npm test                    # ejecutar todos
npm run test:watch          # modo watch (desarrollo)
```

Cubren funciones de parsing, normalización y lógica de scrapers:

| Archivo | Lo que testea |
|---------|---------------|
| `src/utils.test.ts` | `DebugLog`, `deduplicateMovements` |
| `src/banks/bci.test.ts` | `normalizeBciApiMovements` (parsing de movimientos BCI) |
| `src/banks/santander.test.ts` | `normalizeSantanderApiMovements` (parsing Santander) |
| `src/intercept.test.ts` | Sistema de intercepción de requests |

**No hay tests de integración** (no se puede simular un banco real). Los scrapers se prueban manualmente con cuentas reales.

### Manuales (`test/`)

```bash
node test/falabella.mjs     # Prueba manual del scraper Falabella
node test/bchile.mjs        # Prueba manual del scraper BCHILE
```

Estos scripts requieren credenciales reales y Chrome. Se usan para verificar que el scraper funciona antes de abrir un PR.

### CI

Actualmente **no hay CI de tests** (los tests unitarios se ejecutan localmente). Pendiente agregar GitHub Action que corra `npm test` en cada PR.

---

## 12. 📄 Licencia

MIT — Copyright original del proyecto open-banking-chile.

Hecho en Chile 🇨🇱


<!-- BEGIN CLEVERS WORKFLOW v1 -->
# Flujo de trabajo Clevers — todos los proyectos R:\

> Fuente única de verdad sincronizada en cada `AGENTS.md` de los proyectos R:\
> por el script `R:\_shared\sync-workflow.ps1`. No editar manualmente en los
> proyectos; editar acá y volver a correr el script.

## Idioma y tono (cross-cutting)

- Responde en **español latinoamericano neutro**.
- Sin voseo rioplatense ni marcadores argentinos ("che", "vos", "re" como adverbio, "guita", "boludo", "dale" como confirmación vaga, "de una"). Sí es aceptable el español chileno natural cuando surge ("cachai", "po", "lucas").
- Conciso: respuestas <4 líneas salvo que pidan detalle.
- Sin emojis salvo pedido explícito.
- Profesional pero cercano, sin diminuciones innecesarias.
- Si el `AGENTS.md` de un proyecto define convenciones distintas, **prevalece el del proyecto**.

## 1. Skill discovery (inicio de sesión)

Antes de actuar en una tarea no trivial:

- Listá las skills disponibles con la herramienta `skill`.
- Activá las relevantes al dominio (`laravel-best-practices`, `livewire-development`, `fluxui-development`, `pest-testing`, `fortify-development`, `tailwindcss-development`, `laravel-permission-development`, `ai-sdk-development`, `cloudflare`, `echo-development`, etc.).
- Si el proyecto tiene skills propias en `.agents/skills/`, priorizá esas.

## 2. Todo discipline (multi-step)

- Tareas con **3+ pasos distintos** → usá `todowrite` para planificar antes de empezar.
- Marcá `in_progress` al arrancar, `completed` al cerrar cada paso.
- Si un paso se bloquea, dejalo `in_progress` y agregá un follow-up específico describiendo el blocker.

## 3. Subagent delegation

- **Búsquedas de archivos / patrones / estructura** → `task` con `subagent_type: "explore"`.
- **Tareas multi-paso complejas / investigación profunda** → `task` con `subagent_type: "general"`.
- **No dupliques trabajo**: si ya hay un subagent corriendo, esperá su resultado antes de relanzar.
- **No delegues trabajo trivial** que podés resolver directo en 1-2 llamadas.
- Subagents NO heredan el contexto de la conversación principal — pasales explícitamente lo que necesitan.

## 4. Read before edit

- **Nunca edites sin leer primero.** Antes de tocar un archivo, leelo completo (no solo las líneas que pensás cambiar).
- Si vas a modificar convención (naming, imports, estilo), leé 1-2 archivos hermanos para confirmar el patrón vigente.
- Si el archivo no existe todavía, leé la convención de la carpeta (sibling más cercano).

## 5. Convention matching

Antes de crear código nuevo, buscá archivos hermanos para inferir:

- Estructura de carpetas y naming (`kebab-case` vs `snake_case` vs `PascalCase`).
- Imports (orden, grupos, absolutos vs relativos).
- Patrones de testing.
- Formas de nombrar modelos, requests, controllers, jobs, etc.
- Si hay conflicto entre una regla global del playbook y una convención local del proyecto, **prevalece la local**.

## 6. TDD donde haya tests

Si el proyecto tiene suite de tests **y** vas a cambiar comportamiento observable:

1. Escribí un test que reproduzca el bug o defina el comportamiento nuevo.
2. Confirmá que falla (red) — si pasa al primer intento, el test no está probando nada.
3. Implementá el cambio mínimo para hacerlo pasar.
4. Confirmá que pasa (green).
5. Refactorizá si hace falta, con tests en verde todo el tiempo.

Si el proyecto **no** tiene tests o son exploratorios, no inventes tests nuevos — seguí las reglas del proyecto.

## 7. Verificación antes de "done"

Antes de marcar algo como completado, corré las verificaciones que apliquen:

| Stack | Comando |
|---|---|
| **PHP / Laravel** | `vendor/bin/pint --dirty --format agent` y `php artisan test --compact` (o subset relevante con `--filter`) |
| **JS/TS** | `npm run lint` (o equivalente) y `npm test` |
| **Rust** | `cargo fmt --all && cargo clippy -- -D warnings` y `cargo test` |
| **Astro / sitios estáticos** | `npm run build` + revisar página afectada en dev server |
| **Flutter / Dart** | `dart format .` + `dart analyze` + `flutter test` |

Si una verificación falla, **NO** reportes como hecho. Si la saltabas por buena razón, documentala explícitamente.

## 8. Lo que NO se hace (cross-cutting)

- No commitear sin pedido explícito del usuario.
- No pushear a `main` (ni a `master`) sin autorización explícita en la misma sesión.
- No commitear secretos, tokens, credenciales, archivos `.env`, dumps de DB, ni datos de clientes.
- No inventar APIs, paquetes, ni funciones que no existen — verificá primero en el código real.
- No instalar ni remover dependencias sin aprobación.
- No crear archivos de documentación (`.md`, `README`) salvo pedido explícito.
- No usar emojis salvo pedido explícito.
- No declarar "listo" sin haber corrido las verificaciones que apliquen.
- No saltarte el AGENTS.md del proyecto por seguir este playbook.
<!-- END CLEVERS WORKFLOW v1 -->
