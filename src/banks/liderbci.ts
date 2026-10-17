import type { Page } from "puppeteer-core";
import type { BankMovement, BankScraper, CreditCardBalance, ScrapeResult, ScraperOptions } from "../types.js";
import { MOVEMENT_SOURCE } from "../types.js";
import { closePopups, delay, deduplicateMovements, normalizeDate } from "../utils.js";
import { runScraper } from "../infrastructure/scraper-runner.js";
import type { BrowserSession } from "../infrastructure/browser.js";
import { clickSubmit, detectLoginError, fillPassword, fillRut } from "../actions/login.js";

const LOGIN_URL = "https://www.liderbciserviciosfinancieros.cl/";
const BANK_ID = "liderbci";

async function hasCaptcha(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const response = document.querySelector<HTMLInputElement>('[name="cf-turnstile-response"]');
    if (response) return !response.value;
    return Boolean(document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .g-recaptcha, .h-captcha, .cf-turnstile, [id*="cf-chl-widget"]'));
  });
}

async function waitForCaptcha(page: Page, debugLog: string[], timeoutSec: number): Promise<boolean> {
  debugLog.push(`  Turnstile detected — waiting for manual completion (${timeoutSec}s max)...`);
  const started = Date.now();
  while ((Date.now() - started) / 1000 < timeoutSec) {
    if (!await hasCaptcha(page)) return true;
    await delay(1000);
  }
  return false;
}

async function clickText(page: Page, texts: string[]): Promise<boolean> {
  return page.evaluate((candidates: string[]) => {
    const normalized = candidates.map((value) => value.toLocaleLowerCase("es"));
    for (const element of Array.from(document.querySelectorAll("a, button, [role='button'], [role='tab']"))) {
      const text = (element as HTMLElement).innerText?.replace(/\s+/g, " ").trim().toLocaleLowerCase("es") || "";
      if (!normalized.some((candidate) => text === candidate || text.includes(candidate))) continue;
      if ((element as HTMLButtonElement).disabled || element.getAttribute("aria-disabled") === "true") continue;
      (element as HTMLElement).click(); return true;
    }
    return false;
  }, texts);
}

export function parseLiderBciAmount(value: string): number | null {
  const negative = /-|cargo|compra|deuda/i.test(value);
  const digits = value.replace(/[^\d]/g, "");
  if (!digits) return null;
  const amount = Number.parseInt(digits, 10);
  return Number.isFinite(amount) && amount > 0 ? (negative ? -amount : amount) : null;
}

async function extractMovements(page: Page, source: BankMovement["source"]): Promise<BankMovement[]> {
  const rows = await page.evaluate((movementSource: string) => {
    const datePattern = /\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/;
    const output: Array<{ date: string; description: string; amount: string; source: string }> = [];
    for (const table of Array.from(document.querySelectorAll("table"))) {
      const headers = Array.from(table.querySelectorAll("thead th, thead td")).map((cell) => (cell as HTMLElement).innerText?.toLocaleLowerCase("es") || "");
      const amountIndex = headers.findIndex((header) => /monto|importe|valor|total/.test(header));
      for (const row of Array.from(table.querySelectorAll("tbody tr, tr"))) {
        const cells = Array.from(row.querySelectorAll("td")).map((cell) => (cell as HTMLElement).innerText?.trim() || "");
        const dateIndex = cells.findIndex((cell) => datePattern.test(cell));
        if (cells.length < 2 || dateIndex < 0) continue;
        const amount = cells[amountIndex >= 0 ? amountIndex : cells.length - 1] || "";
        output.push({ date: cells[dateIndex].match(datePattern)?.[1] || "", description: cells.find((cell, index) => index !== dateIndex && index !== amountIndex && cell.trim()) || "", amount, source: movementSource });
      }
    }
    return output;
  }, source);
  return rows.flatMap((row) => {
    const amount = parseLiderBciAmount(row.amount);
    if (amount === null || !row.description) return [];
    const credit = /abono|devoluci[oó]n|pago/i.test(row.description) || /^\s*-/.test(row.amount);
    return [{ date: normalizeDate(row.date), description: row.description.replace(/\s+/g, " ").trim(), amount: credit ? Math.abs(amount) : -Math.abs(amount), balance: 0, source: row.source as BankMovement["source"] }];
  });
}

async function extractBalance(page: Page): Promise<{ used: number; available: number; total: number } | null> {
  return page.evaluate(() => {
    const text = document.body?.innerText || "";
    const after = (labels: string[]) => {
      const lower = text.toLocaleLowerCase("es");
      for (const label of labels) {
        const position = lower.indexOf(label);
        const match = position >= 0 ? text.slice(position, position + 120).match(/\$\s*([\d.]+)/) : null;
        if (match) return Number.parseInt(match[1].replace(/\./g, ""), 10) || 0;
      }
      return 0;
    };
    const used = after(["utilizado", "saldo utilizado"]); const available = after(["cupo disponible", "disponible"]); const total = after(["cupo total", "cupo asignado"]);
    return used || available || total ? { used, available, total } : null;
  });
}

async function scrapeLiderBci(session: BrowserSession, options: ScraperOptions): Promise<ScrapeResult> {
  const { page, debugLog, screenshot: save } = session; const progress = options.onProgress || (() => {});
  const failure = async (error: string): Promise<ScrapeResult> => ({ success: false, bank: BANK_ID, accounts: [], error, screenshot: (await page.screenshot({ encoding: "base64" })) as string, debug: debugLog.join("\n") });
  progress("Abriendo Lider Bci..."); await page.goto(LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 40000 }); await delay(1500); await closePopups(page); await save(page, "01-login");
  if (!await fillRut(page, options.rut, { rutFormat: "dash", rutSelectors: ["input[name='rut']", "input[id*='rut']"] })) return failure("No se encontró el campo de RUT de Lider Bci.");
  if (!await fillPassword(page, options.password, { passwordSelectors: ["input[name*='clave']", "input[id*='clave']"] })) return failure("No se encontró el campo de clave de Lider Bci.");
  const navigation = page.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 }).catch(() => undefined); await clickSubmit(page, page, { submitTexts: ["ingresar"] }); await delay(2500);
  if (await hasCaptcha(page)) {
    if (!options.headful) return failure("Cloudflare Turnstile detectado. Ejecuta nuevamente con headful: true para resolverlo manualmente.");
    progress("Cloudflare Turnstile detectado — resuélvelo en la ventana de Chrome...");
    if (!await waitForCaptcha(page, debugLog, Number.parseInt(process.env.LIDERBCI_CAPTCHA_TIMEOUT || "180", 10))) return failure("Timeout esperando resolver Cloudflare Turnstile.");
    const afterCaptcha = page.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 }).catch(() => undefined); await clickSubmit(page, page, { submitTexts: ["ingresar"] }); await afterCaptcha;
  } else await navigation;
  await delay(1500); await save(page, "02-post-login");
  const loginError = await detectLoginError(page); if (loginError) return failure(`Error del banco: ${loginError}`);
  const loginFormVisible = await page.evaluate(() => Array.from(document.querySelectorAll("input[type='password']")).some((input) => (input as HTMLElement).offsetParent !== null));
  if (loginFormVisible) return failure("El inicio de sesión no avanzó; revisa el RUT, la clave o una validación pendiente.");
  const balance = await extractBalance(page); const pending = await extractMovements(page, MOVEMENT_SOURCE.credit_card_unbilled);
  if (await clickText(page, ["movimientos", "estado de cuenta", "movimientos facturados"])) await delay(1800);
  const movements = deduplicateMovements([...pending, ...await extractMovements(page, MOVEMENT_SOURCE.credit_card_billed)]);
  const creditCard: CreditCardBalance = { label: "Tarjeta Lider Bci", ...(balance ? { national: balance } : {}), movements };
  return { success: true, bank: BANK_ID, accounts: [], creditCards: [creditCard], debug: debugLog.join("\n") };
}

const liderbci: BankScraper = { id: BANK_ID, name: "Tarjeta Lider Bci", url: LOGIN_URL, scrape: (options) => runScraper(BANK_ID, options, {}, scrapeLiderBci) };
export default liderbci;
