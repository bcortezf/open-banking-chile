import type { Page } from "puppeteer-core";
import type { AccountBalance, BankMovement, BankScraper, CreditCardBalance, MovementSource, ScrapeResult, ScraperOptions } from "../types.js";
import { MOVEMENT_SOURCE } from "../types.js";
import { delay, normalizeOwner, parseChileanAmount } from "../utils.js";
import { runScraper } from "../infrastructure/scraper-runner.js";
import type { BrowserSession } from "../infrastructure/browser.js";

// ─── Constants ───────────────────────────────────────────────────

const LOGIN_URL = "https://web.bancoripley.cl/login";
const BANK_ID = "ripley";

/**
 * Banco Ripley's web app (web.bancoripley.cl) is an Angular SPA. Its API
 * responses are encrypted at the application layer (`encryptedMessage`), so
 * this scraper reads the rendered DOM instead of intercepting JSON.
 *
 * The page never reaches network idle (analytics/long-polling), so every wait
 * here is on a selector, a URL or a text condition — never on networkidle.
 */

const MONTHS: Record<string, string> = {
  enero: "01", febrero: "02", marzo: "03", abril: "04", mayo: "05", junio: "06",
  julio: "07", agosto: "08", septiembre: "09", setiembre: "09", octubre: "10",
  noviembre: "11", diciembre: "12",
};

// ─── Pure parsers (exported for tests) ──────────────────────────

function formatDate(d: Date): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${d.getFullYear()}`;
}

/**
 * Parses a movement-list day header to DD-MM-YYYY.
 * "Viernes, 28 de agosto 2026" → "28-08-2026". Also accepts "Hoy" / "Ayer".
 * Returns null for anything that is not a date header.
 */
export function parseRipleyDate(header: string, now: Date = new Date()): string | null {
  const text = header.trim().toLowerCase();
  if (/^hoy\b/.test(text)) return formatDate(now);
  if (/^ayer\b/.test(text)) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return formatDate(d);
  }
  const m = text.match(/(\d{1,2})\s+de\s+([a-záéíóú]+)\s+(?:de(?:l)?\s+)?(\d{4})/);
  if (!m) return null;
  const month = MONTHS[m[2]];
  if (!month) return null;
  return `${m[1].padStart(2, "0")}-${month}-${m[3]}`;
}

/** One entry of a rendered movement list, in DOM order. */
export interface RawListItem {
  kind: "header" | "row";
  /** Day header text (kind = "header") */
  text?: string;
  /** Merchant / movement name (kind = "row") */
  description?: string;
  /** Signed amount as displayed, e.g. "-$11.125" or "+$101.179" (kind = "row") */
  amount?: string;
}

/**
 * Runs inside the browser. Reads the visible movement list in DOM order:
 * day headers are `p.paragraph-xs`, movements are `div[role=button]` rows with
 * the name in `.label-md-v2` and the signed amount in `.label-lg-v2`.
 * Must stay self-contained (it is serialized into the page).
 */
export function readMovementListInPage(): RawListItem[] {
  const items: RawListItem[] = [];
  const nodes = Array.from(document.querySelectorAll("p.paragraph-xs, div[role='button']"));
  for (const el of nodes) {
    if ((el as HTMLElement).offsetParent === null) continue;
    if (el.matches("p.paragraph-xs")) {
      items.push({ kind: "header", text: (el.textContent || "").replace(/\s+/g, " ").trim() });
      continue;
    }
    const desc = el.querySelector(".label-md-v2");
    const amount = el.querySelector(".label-lg-v2");
    if (!desc || !amount) continue;
    const amountText = (amount.textContent || "").replace(/\s+/g, "");
    if (!/\$\d/.test(amountText)) continue;
    items.push({
      kind: "row",
      description: (desc.textContent || "").replace(/\s+/g, " ").trim(),
      amount: amountText,
    });
  }
  return items;
}

/**
 * Turns raw list items into BankMovements. Rows inherit the date of the last
 * header above them; rows under an unparseable header are dropped (counted in
 * `skipped`). Amount signs come from the site: "-" = cargo, "+" = abono.
 */
export function toMovements(
  items: RawListItem[],
  source: MovementSource,
  extra: Partial<Pick<BankMovement, "owner" | "card">> = {},
  now: Date = new Date(),
): { movements: BankMovement[]; skipped: number } {
  const movements: BankMovement[] = [];
  let currentDate: string | null = null;
  let skipped = 0;
  for (const item of items) {
    if (item.kind === "header") {
      currentDate = parseRipleyDate(item.text || "", now);
      continue;
    }
    const amount = parseChileanAmount(item.amount || "");
    if (!currentDate || !item.description || amount === 0) {
      skipped++;
      continue;
    }
    movements.push({
      date: currentDate,
      description: item.description,
      amount,
      balance: 0,
      source,
      ...extra,
    });
  }
  return { movements, skipped };
}

function amountAfter(text: string, label: RegExp): number | undefined {
  const m = text.match(new RegExp(`${label.source}\\s*\\$\\s*([\\d.]+)`, "i"));
  return m ? parseInt(m[1].replace(/\./g, ""), 10) : undefined;
}

/** Parses the account product card text ("Cuenta Corriente N° 401 834 4611 … Disponible $ 195"). */
export function parseAccountSummary(text: string): { label: string; balance?: number } {
  // Prefer the product card ("Cuenta Corriente\nN° …") over the sidebar link ("Cuenta corriente")
  const kind = (text.match(/Cuenta (Corriente|Vista)\s*N°/i) ?? text.match(/Cuenta (Corriente|Vista)/i))?.[1] ?? "Corriente";
  const type = `Cuenta ${kind[0].toUpperCase()}${kind.slice(1).toLowerCase()}`;
  const number = text.match(/N°\s*([\d ]{4,})/)?.[1].replace(/\s/g, "");
  return {
    label: number ? `${type} ****${number.slice(-4)}` : type,
    balance: amountAfter(text, /Disponible/),
  };
}

/** Parses the credit-card product card text (Disponible / Utilizado / Total / Próxima facturación). */
export function parseCardSummary(text: string): {
  last4?: string;
  holder?: string;
  national?: { used: number; available: number; total: number };
  nextBillingDate?: string;
} {
  const cardMatch = text.match(/(Titular|Adicional)\s*\*+\s*(\d{4})/i);
  const available = amountAfter(text, /Disponible/);
  const used = amountAfter(text, /Utilizado/);
  const total = amountAfter(text, /Total/);
  const billing = text.match(/Pr[oó]xima facturaci[oó]n\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  return {
    last4: cardMatch?.[2],
    holder: cardMatch?.[1],
    national:
      available !== undefined || used !== undefined
        ? {
          used: used ?? 0,
          available: available ?? 0,
          total: total ?? (used ?? 0) + (available ?? 0),
        }
        : undefined,
    nextBillingDate: billing
      ? `${billing[1].padStart(2, "0")}-${billing[2].padStart(2, "0")}-${billing[3]}`
      : undefined,
  };
}

// ─── Page helpers ───────────────────────────────────────────────

/** Remove Synerise marketing overlays (popups, top banners) that block clicks. */
async function removeOverlays(page: Page): Promise<void> {
  await page.evaluate(() => {
    document
      .querySelectorAll(".snrs-modal-wrapper, #snrs-topbar, .popup-backdrop, lib-backdrop-modal")
      .forEach((el) => el.remove());
  }).catch(() => {});
  await page.keyboard.press("Escape").catch(() => {});
}

/** Click the deepest visible element whose own text matches exactly (or by regex). */
async function clickByText(page: Page, target: string | RegExp): Promise<boolean> {
  await removeOverlays(page);
  const pattern = typeof target === "string" ? { s: target, flags: "" , exact: true } : { s: target.source, flags: target.flags, exact: false };
  return page.evaluate(({ s, flags, exact }) => {
    const re = exact ? null : new RegExp(s, flags);
    const matches = Array.from(document.querySelectorAll<HTMLElement>("body *")).filter((el) => {
      if (el.offsetParent === null) return false;
      const text = (el.innerText || "").replace(/\s+/g, " ").trim();
      return re ? re.test(text) && text.length < 60 : text === s;
    });
    // Deepest match = one with no matching descendant
    const leaf = matches.find((el) => !matches.some((other) => other !== el && el.contains(other)));
    if (!leaf) return false;
    leaf.click();
    return true;
  }, pattern);
}

async function waitForPath(page: Page, pattern: RegExp, timeout: number): Promise<boolean> {
  return page
    .waitForFunction((src: string) => new RegExp(src).test(location.pathname), { timeout, polling: 500 }, pattern.source)
    .then(() => true)
    .catch(() => false);
}

async function pageText(page: Page): Promise<string> {
  return page.evaluate(() => document.body.innerText || "");
}

/** Wait until the product card shows a real "Disponible $ …" amount (it renders dots while loading). */
async function waitForBalances(page: Page): Promise<void> {
  await page
    .waitForFunction(() => /Disponible\s*\$\s*\d/.test(document.body.innerText || ""), { timeout: 15000, polling: 500 })
    .catch(() => {});
}

/** Wait for the movement list to render and settle (same row count twice in a row). */
async function readSettledList(page: Page): Promise<RawListItem[]> {
  await page.waitForSelector("p.paragraph-xs", { timeout: 15000 }).catch(() => {});
  let previous = -1;
  let items: RawListItem[] = [];
  for (let i = 0; i < 6; i++) {
    items = await page.evaluate(readMovementListInPage);
    if (items.length === previous) break;
    previous = items.length;
    await delay(1500);
  }
  return items;
}

async function detectCaptchaChallenge(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/enterprise/bframe"]');
    if (!frame) return false;
    const rect = frame.getBoundingClientRect();
    return rect.width > 50 && rect.height > 50 && getComputedStyle(frame).visibility !== "hidden";
  }).catch(() => false);
}

/**
 * Visible login error, if any. The login form keeps its error messages
 * ("RUT incorrecto", …) permanently in the DOM, hidden with a `hidden` class
 * and zero size, so the generic detectLoginError() reports false positives
 * here. Only rendered, non-empty-box elements count.
 */
async function detectVisibleLoginError(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const pattern = /(incorrect|inv[aá]lid|bloquead|err[oó]ne|intenta nuevamente|no (es|son) v[aá]lid|problema|intentos)/i;
    const candidates = document.querySelectorAll<HTMLElement>(
      '[class*="error"], [class*="alert"], [role="alert"], [role="dialog"], [class*="toast"], [class*="snack"]',
    );
    for (const el of Array.from(candidates)) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const text = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (text.length < 4 || text.length > 250 || /olvid[eé] mi clave/i.test(text)) continue;
      if (pattern.test(text)) return text;
    }
    return null;
  }).catch(() => null);
}

// ─── Steps ──────────────────────────────────────────────────────

type Fail = { success: false; error: string };

async function login(page: Page, options: ScraperOptions, debugLog: string[], progress: (s: string) => void): Promise<true | Fail> {
  debugLog.push("1. Navigating to login...");
  progress("Abriendo sitio de Banco Ripley...");
  await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  const rutInput = await page.waitForSelector("input[name='rut']", { visible: true, timeout: 30000 }).catch(() => null);
  if (!rutInput) return { success: false, error: "No se encontró el formulario de login" };
  await delay(1500);
  await removeOverlays(page);

  debugLog.push("2. Filling RUT...");
  progress("Ingresando RUT...");
  await rutInput.click();
  await page.keyboard.type(options.rut.replace(/[.\-\s]/g, ""), { delay: 60 });

  debugLog.push("3. Filling password...");
  progress("Ingresando clave...");
  const pwdInput = await page.$("input[name='password']");
  if (!pwdInput) return { success: false, error: "No se encontró campo de clave" };
  await pwdInput.click();
  await page.keyboard.type(options.password, { delay: 90 });
  await delay(500);

  debugLog.push("4. Submitting login...");
  progress("Iniciando sesión...");
  if (!(await clickByText(page, "Ingresar"))) await page.keyboard.press("Enter");

  const deadline = Date.now() + 40000;
  let captchaNotified = false;
  while (Date.now() < deadline) {
    if (await waitForPath(page, /^\/home/, 1000)) {
      debugLog.push("5. Login OK!");
      progress("Sesión iniciada");
      return true;
    }
    if (await detectCaptchaChallenge(page)) {
      if (!options.headful) {
        return { success: false, error: "reCAPTCHA detectado en modo headless. Ejecuta nuevamente con --headful para resolverlo manualmente." };
      }
      if (!captchaNotified) {
        debugLog.push("  reCAPTCHA detectado — resuélvelo en el navegador...");
        progress("reCAPTCHA detectado — resuélvelo en el navegador...");
        captchaNotified = true;
      }
      continue;
    }
    const error = await detectVisibleLoginError(page);
    if (error) return { success: false, error: `Error del banco: ${error}` };
  }
  return { success: false, error: "Timeout esperando el inicio de sesión" };
}

async function scrapeAccount(session: BrowserSession, progress: (s: string) => void): Promise<AccountBalance | null> {
  const { page, debugLog } = session;
  debugLog.push("6. [Cuenta] Opening account movements...");
  progress("Abriendo movimientos de cuenta corriente...");
  if (!(await clickByText(page, "Movimientos")) || !(await waitForPath(page, /account-balance\/accounts/, 15000))) {
    debugLog.push("  [Cuenta] No account movements link found (credit-card-only client?)");
    return null;
  }
  await waitForBalances(page);
  const summary = parseAccountSummary(await pageText(page));
  const items = await readSettledList(page);
  const { movements, skipped } = toMovements(items, MOVEMENT_SOURCE.account);
  debugLog.push(`  [Cuenta] ${summary.label}: balance=${summary.balance ?? "?"}, ${movements.length} movements${skipped ? ` (${skipped} skipped)` : ""}`);
  await session.screenshot(page, "ripley-02-account");
  return { label: summary.label, balance: summary.balance, movements };
}

async function goHome(page: Page): Promise<boolean> {
  if (await waitForPath(page, /^\/home\/?$/, 500)) return true;
  await clickByText(page, "Inicio");
  const ok = await waitForPath(page, /^\/home\/?$/, 15000);
  await delay(2000);
  await removeOverlays(page);
  return ok;
}

async function readCardTab(page: Page, tab: string, source: MovementSource, extra: Partial<BankMovement>, debugLog: string[]): Promise<BankMovement[]> {
  const before = JSON.stringify(await page.evaluate(readMovementListInPage));
  const clicked = await clickByText(page, tab);
  if (!clicked) debugLog.push(`  [TC] Tab "${tab}" not found`);
  // Wait for the list to change after switching tabs (or give up after a few seconds)
  for (let i = 0; i < 8; i++) {
    await delay(750);
    if (JSON.stringify(await page.evaluate(readMovementListInPage)) !== before) break;
  }
  const { movements, skipped } = toMovements(await readSettledList(page), source, extra);
  debugLog.push(`  [TC] ${tab}: ${movements.length} movements${skipped ? ` (${skipped} skipped)` : ""}`);
  return movements;
}

async function scrapeCreditCard(session: BrowserSession, brand: string | undefined, progress: (s: string) => void): Promise<CreditCardBalance | null> {
  const { page, debugLog } = session;
  debugLog.push("7. [TC] Opening credit card...");
  progress("Abriendo tarjeta de crédito...");
  if (!(await goHome(page))) debugLog.push("  [TC] Could not confirm return to home");
  if (!(await clickByText(page, /^(Titular|Adicional)\s*\*+\s*\d{4}$/)) || !(await waitForPath(page, /account-balance\/credit-cards/, 15000))) {
    debugLog.push("  [TC] No credit card found on dashboard");
    return null;
  }
  await waitForBalances(page);
  await page.waitForFunction(() => /No facturado/.test(document.body.innerText || ""), { timeout: 15000 }).catch(() => {});
  const summary = parseCardSummary(await pageText(page));
  const card = summary.last4 ? `****${summary.last4}` : undefined;
  const label = ["Tarjeta Ripley", brand, summary.holder, card].filter(Boolean).join(" ");
  const extra: Partial<BankMovement> = {
    ...(card ? { card } : {}),
    ...(summary.holder ? { owner: normalizeOwner(summary.holder) } : {}),
  };
  debugLog.push(`  [TC] ${label}: used=${summary.national?.used ?? "?"} available=${summary.national?.available ?? "?"} total=${summary.national?.total ?? "?"}`);

  progress("Extrayendo movimientos TC por facturar...");
  const unbilled = await readCardTab(page, "No facturado", MOVEMENT_SOURCE.credit_card_unbilled, extra, debugLog);
  await session.screenshot(page, "ripley-03-tc-unbilled");
  // The "Próxima facturación" banner lives inside the unbilled tab and can render after the card summary
  const nextBillingDate = summary.nextBillingDate ?? parseCardSummary(await pageText(page)).nextBillingDate;
  progress("Extrayendo movimientos TC facturados...");
  const billed = await readCardTab(page, "Facturados", MOVEMENT_SOURCE.credit_card_billed, extra, debugLog);
  await session.screenshot(page, "ripley-04-tc-billed");

  return {
    label,
    ...(summary.national ? { national: summary.national } : {}),
    ...(nextBillingDate ? { nextBillingDate } : {}),
    movements: [...unbilled, ...billed],
  };
}

// ─── Main scrape function ────────────────────────────────────────

async function scrapeRipley(session: BrowserSession, options: ScraperOptions): Promise<ScrapeResult> {
  const { page, debugLog } = session;
  const progress = options.onProgress || (() => {});
  const fail = async (error: string): Promise<ScrapeResult> => ({
    success: false,
    bank: BANK_ID,
    accounts: [],
    error,
    screenshot: (await page.screenshot({ encoding: "base64" }).catch(() => undefined)) as string | undefined,
    debug: debugLog.join("\n"),
  });

  const loggedIn = await login(page, options, debugLog, progress);
  if (loggedIn !== true) return fail(loggedIn.error);

  await page.waitForFunction(() => /Disponible/.test(document.body.innerText || ""), { timeout: 20000 }).catch(() => {});
  await delay(2000);
  await removeOverlays(page);
  await session.screenshot(page, "ripley-01-home");
  const brand = (await pageText(page)).match(/Tarjeta Cr[eé]dito\s+(Mastercard|Visa)/i)?.[1];

  const account = await scrapeAccount(session, progress);
  const creditCard = await scrapeCreditCard(session, brand, progress);

  if (!account && !creditCard) return fail("No se encontraron productos (cuenta ni tarjeta) en el dashboard");

  const total = (account?.movements.length ?? 0) + (creditCard?.movements?.length ?? 0);
  debugLog.push(`8. Total: ${total} movements`);
  progress(`Listo — ${total} movimientos`);

  return {
    success: true,
    bank: BANK_ID,
    accounts: account ? [account] : [],
    creditCards: creditCard ? [creditCard] : [],
    debug: debugLog.join("\n"),
  };
}

// ─── Export ──────────────────────────────────────────────────────

const ripley: BankScraper = {
  id: BANK_ID,
  name: "Banco Ripley",
  url: LOGIN_URL,
  scrape: (options) => runScraper(BANK_ID, options, {}, scrapeRipley),
};

export default ripley;
