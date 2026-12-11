// Finds a Playwright-cached Chromium (newest first). Override with PELL_CHROME=/path/to/chrome.
import fs from 'fs'; import path from 'path';
export function chromePath() {
  if (process.env.PELL_CHROME) return process.env.PELL_CHROME;
  const base = path.join(process.env.HOME, '.cache/ms-playwright');
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split('-')[1] - a.split('-')[1]) : [];
  for (const d of dirs) for (const sub of ['chrome-linux64', 'chrome-linux-arm64', 'chrome-linux']) {
    const f = path.join(base, d, sub, 'chrome');
    if (fs.existsSync(f)) return f;
  }
  return undefined;
}
