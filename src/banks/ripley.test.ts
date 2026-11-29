import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { findTestChromium } from "../test-helpers.js";
import {
  parseAccountSummary,
  parseCardSummary,
  parseRipleyDate,
  readMovementListInPage,
  toMovements,
  type RawListItem,
} from "./ripley.js";

const NOW = new Date(2026, 10, 29, 12, 0, 0); // 29-11-2026

describe("parseRipleyDate", () => {
  it("parses long Spanish day headers", () => {
    expect(parseRipleyDate("Viernes, 28 de agosto 2026")).toBe("28-08-2026");
    expect(parseRipleyDate("  Domingo, 5 de noviembre 2026 ")).toBe("05-11-2026");
    expect(parseRipleyDate("Miércoles, 23 de septiembre 2026")).toBe("23-09-2026");
    expect(parseRipleyDate("Martes, 1 de setiembre de 2026")).toBe("01-09-2026");
  });

  it("resolves Hoy / Ayer relative to now", () => {
    expect(parseRipleyDate("Hoy", NOW)).toBe("29-11-2026");
    expect(parseRipleyDate("Ayer", NOW)).toBe("28-11-2026");
  });

  it("returns null for non-date text", () => {
    expect(parseRipleyDate("Próxima facturación 15/12/2026")).toBeNull();
    expect(parseRipleyDate("Ofertas para ti")).toBeNull();
    expect(parseRipleyDate("Lunes, 3 de brumario 2026")).toBeNull();
  });
});

describe("toMovements", () => {
  const items: RawListItem[] = [
    { kind: "header", text: "Sábado, 28 de noviembre 2026" },
    { kind: "row", description: "Pago en linea", amount: "+$101.285" },
    { kind: "row", description: "Seguro Ejemplo", amount: "-$11.176" },
    { kind: "header", text: "Lunes, 23 de noviembre 2026" },
    { kind: "row", description: "Comercio Uno", amount: "-$2.480" },
  ];

  it("assigns each row the date of the header above it and keeps the site's sign", () => {
    const { movements, skipped } = toMovements(items, "credit_card_billed", { card: "****1234", owner: "titular" });
    expect(skipped).toBe(0);
    expect(movements).toEqual([
      { date: "28-11-2026", description: "Pago en linea", amount: 101285, balance: 0, source: "credit_card_billed", card: "****1234", owner: "titular" },
      { date: "28-11-2026", description: "Seguro Ejemplo", amount: -11176, balance: 0, source: "credit_card_billed", card: "****1234", owner: "titular" },
      { date: "23-11-2026", description: "Comercio Uno", amount: -2480, balance: 0, source: "credit_card_billed", card: "****1234", owner: "titular" },
    ]);
  });

  it("skips rows with no parseable date above them instead of misdating them", () => {
    const { movements, skipped } = toMovements(
      [
        { kind: "row", description: "Huérfano", amount: "-$1.000" },
        { kind: "header", text: "Sin fecha" },
        { kind: "row", description: "Bajo header inválido", amount: "-$2.000" },
        { kind: "header", text: "Hoy" },
        { kind: "row", description: "Compra hoy", amount: "-$3.000" },
      ],
      "account",
      {},
      NOW,
    );
    expect(skipped).toBe(2);
    expect(movements.map((m) => [m.date, m.description])).toEqual([["29-11-2026", "Compra hoy"]]);
  });
});

describe("parseAccountSummary", () => {
  it("builds a masked label and reads the available balance", () => {
    const text = "Saldos y movimientos\nCuenta Corriente\nN° 400 000 1234\nDisponible\n$ 1.195\nTarjeta Débito";
    expect(parseAccountSummary(text)).toEqual({ label: "Cuenta Corriente ****1234", balance: 1195 });
  });

  it("labels from the product card, not the lowercase sidebar link", () => {
    const text = "Inicio\nCuenta corriente\nTarjeta de Crédito\nCuenta Corriente\nN° 400 000 1234\nDisponible\n$ 5";
    expect(parseAccountSummary(text).label).toBe("Cuenta Corriente ****1234");
  });

  it("leaves balance undefined while the card still shows loading dots", () => {
    expect(parseAccountSummary("Cuenta Corriente\nN° 400 000 1234\nDisponible • •").balance).toBeUndefined();
  });
});

describe("parseCardSummary", () => {
  it("reads holder, last 4, cupo and next billing date", () => {
    const text = [
      "Saldos y Movimientos", "Tarjeta Crédito", "Titular ****1234", "Ver datos",
      "Disponible", "$ 900.000", "Utilizado", "$ 100.500", "Total", "$ 1.000.500",
      "Estado de cuenta", "No facturado", "Facturados", "Próxima facturación 15/12/2026",
    ].join("\n");
    expect(parseCardSummary(text)).toEqual({
      last4: "1234",
      holder: "Titular",
      national: { used: 100500, available: 900000, total: 1000500 },
      nextBillingDate: "15-12-2026",
    });
  });
});

const chromePath = findTestChromium();

/**
 * Trimmed copy of the real markup (Angular attributes and SVG icons removed,
 * data anonymized): info banner, day headers, rows, a hidden row (other
 * breakpoint), and an unrelated role=button without an amount.
 */
const LIST_FIXTURE = `<!DOCTYPE html><html><body>
  <div role="button" class="cursor-pointer">Ver datos</div>
  <div class="pb-4"><lib-info-banner><div class="lib-info-banner-container info">
    <p class="paragraph-sm">Próxima facturación 15/12/2026</p>
  </div></lib-info-banner></div>
  <section>
    <div class="pb-2"><lib-typography><p class="paragraph-xs"> Sábado, 28 de noviembre 2026 </p></lib-typography></div>
    <div tabindex="0" role="button" class="flex items-center gap-3 cursor-pointer">
      <div class="rounded-full"></div>
      <div class="flex flex-col"><div><div>
        <lib-typography><span class="label-md-v2"><span class="block truncate"> Abono Transferencia Desde Otros Bancos </span></span></lib-typography>
        <lib-typography><p class="body-sm"> 20:46 </p></lib-typography>
      </div><div><lib-typography class="text-right"><span class="label-lg-v2"><span> +$128.000 </span></span></lib-typography></div></div></div>
    </div>
    <div tabindex="0" role="button" class="cursor-pointer" style="display:none">
      <span class="label-md-v2">Duplicado oculto</span><span class="label-lg-v2">-$9.999</span>
    </div>
    <div class="pb-2 pt-2"><lib-typography><p class="paragraph-xs"> Lunes, 23 de noviembre 2026 </p></lib-typography></div>
    <div tabindex="0" role="button" class="cursor-pointer">
      <span class="label-md-v2"><span>Seguro Ejemplo</span></span>
      <span class="label-lg-v2"><span>-$11.176</span></span>
    </div>
  </section>
</body></html>`;

describe.skipIf(!chromePath)("readMovementListInPage (real Chromium)", () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: chromePath!, headless: true });
    page = await browser.newPage();
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
  });

  it("reads visible headers and rows in DOM order, ignoring hidden and amount-less elements", async () => {
    await page.setContent(LIST_FIXTURE);
    const items = await page.evaluate(readMovementListInPage);
    expect(items).toEqual([
      { kind: "header", text: "Sábado, 28 de noviembre 2026" },
      { kind: "row", description: "Abono Transferencia Desde Otros Bancos", amount: "+$128.000" },
      { kind: "header", text: "Lunes, 23 de noviembre 2026" },
      { kind: "row", description: "Seguro Ejemplo", amount: "-$11.176" },
    ]);
    const { movements } = toMovements(items, "account");
    expect(movements.map((m) => [m.date, m.amount])).toEqual([["28-11-2026", 128000], ["23-11-2026", -11176]]);
  });
});
