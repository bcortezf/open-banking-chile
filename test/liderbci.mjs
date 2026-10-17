import { readFileSync } from "node:fs";
import { liderbci } from "../dist/index.js";
const env = Object.fromEntries(readFileSync(".env", "utf8").split(/\r?\n/).filter((line) => line && !line.startsWith("#") && line.includes("=")).map((line) => { const index = line.indexOf("="); return [line.slice(0, index).trim(), line.slice(index + 1).trim()]; }));
if (!env.LIDERBCI_RUT || !env.LIDERBCI_PASS) throw new Error("Faltan LIDERBCI_RUT o LIDERBCI_PASS en .env");
const result = await liderbci.scrape({ rut: env.LIDERBCI_RUT, password: env.LIDERBCI_PASS, headful: process.argv.includes("--headful"), saveScreenshots: process.argv.includes("--screenshots") });
console.log(JSON.stringify({ success: result.success, error: result.error || null, movements: result.creditCards?.flatMap((card) => card.movements || []).length || 0, ...(process.argv.includes("--debug") ? { debug: result.debug } : {}) }, null, 2));
