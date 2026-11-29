import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { findChrome } from "./utils.js";

/**
 * Resolves a Chromium executable for tests: system Chrome first (same logic
 * as the scrapers), then Playwright's download cache so tests still run on
 * machines without Google Chrome installed.
 */
export function findTestChromium(): string | null {
  const system = findChrome(process.env.CHROME_PATH);
  if (system) return system;

  const cacheRoots = [
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
    path.join(os.homedir(), ".cache", "ms-playwright"),
  ];
  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    const builds = fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const build of builds) {
      const candidates = [
        path.join(root, build, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(root, build, "chrome-mac", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
        path.join(root, build, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
        path.join(root, build, "chrome-linux", "chrome"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}
