#!/usr/bin/env node

const { chromium } = require('playwright');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Data directory — configurable via FOOD_ORDER_DATA env var
const DATA_DIR = process.env.FOOD_ORDER_DATA || path.join(os.homedir(), '.food-order');
const OUTPUT_DIR = path.join(DATA_DIR, 'output');
const COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

const PLATFORMS = {
  ubereats: {
    name: 'Uber Eats',
    baseUrl: 'https://www.ubereats.com',
    feedUrl: 'https://www.ubereats.com/feed?diningMode=DELIVERY',
    cookieFile: 'ubereats_cookies.json',
    requiresCDP: false,
    loginSelectors: ['a:has-text("Log in")', 'button:has-text("Log in")', 'a:has-text("Sign in")', 'button:has-text("Sign in")'],
  },
  doordash: {
    name: 'DoorDash',
    baseUrl: 'https://www.doordash.com',
    feedUrl: 'https://www.doordash.com/',
    cookieFile: 'doordash_cookies.json',
    requiresCDP: true, // Heavy Cloudflare — headless gets blocked
    cdpPort: parseInt(process.env.CDP_PORT || '9223'),
    chromeDataDir: path.join(os.tmpdir(), 'chrome-doordash-profile'),
    loginSelectors: ['a:has-text("Sign In")', 'button:has-text("Sign In")', 'a:has-text("Log In")', 'button:has-text("Log In")'],
  },
};

function log(msg) {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  console.error(`[${ts}] ${msg}`);
}

function cookiePath(platform) {
  return path.join(DATA_DIR, PLATFORMS[platform].cookieFile);
}

function areCookiesFresh(platform) {
  try {
    const stat = fs.statSync(cookiePath(platform));
    return (Date.now() - stat.mtimeMs) < COOKIE_MAX_AGE_MS;
  } catch { return false; }
}

function loadCookies(platform) {
  try { return JSON.parse(fs.readFileSync(cookiePath(platform), 'utf8')); }
  catch { return null; }
}

function saveCookies(platform, cookies) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(cookiePath(platform), JSON.stringify(cookies, null, 2));
  log(`Saved ${cookies.length} cookies for ${platform}`);
}

// Cross-platform Chrome binary detection
function findChromeBinary() {
  // Check env var first
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;

  const candidates = {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ],
    linux: [
      'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
    ],
    win32: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    ],
  };

  const paths = candidates[process.platform] || candidates.linux;
  for (const p of paths) {
    try {
      if (fs.existsSync(p)) return p;
      // Try which/where for non-absolute paths
      if (!path.isAbsolute(p)) {
        const cmd = process.platform === 'win32' ? 'where' : 'which';
        const result = execSync(`${cmd} ${p} 2>/dev/null`).toString().trim();
        if (result) return result;
      }
    } catch {}
  }

  throw new Error(
    'Chrome not found. Install Google Chrome or set CHROME_PATH env var.\n' +
    'Example: export CHROME_PATH="/path/to/chrome"'
  );
}

async function launchBrowser(opts = {}) {
  const { headed = false, platform = 'ubereats' } = opts;
  const config = PLATFORMS[platform];

  if (config.requiresCDP) {
    return launchCDP(config, headed);
  }

  const browser = await chromium.launch({
    headless: !headed,
    channel: 'chrome',
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
    ],
    slowMo: headed ? 50 : 0,
  }).catch(() => {
    return chromium.launch({
      headless: !headed,
      args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
    });
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
    locale: 'en-US',
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });

  return { browser, context, page: null, chromeProcess: null };
}

async function launchCDP(config, headed) {
  const port = config.cdpPort;
  const dataDir = config.chromeDataDir;

  // Check if Chrome is already running on this port
  let alreadyRunning = false;
  try {
    execSync(`curl -s http://localhost:${port}/json/version`, { timeout: 2000 });
    alreadyRunning = true;
    log(`Chrome already running on port ${port}`);
  } catch {}

  let chromeProcess = null;

  if (!alreadyRunning) {
    // Kill any stale process on this port
    try { execSync(`lsof -ti:${port} | xargs kill -9 2>/dev/null`); } catch {}
    await new Promise(r => setTimeout(r, 1000));

    const chromePath = findChromeBinary();
    log(`Launching Chrome from: ${chromePath}`);

    chromeProcess = spawn(chromePath, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${dataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1440,900',
      'about:blank'
    ], { stdio: 'ignore', detached: true });
    chromeProcess.unref();

    // Wait for Chrome to start
    for (let i = 0; i < 15; i++) {
      try {
        execSync(`curl -s http://localhost:${port}/json/version`, { timeout: 2000 });
        break;
      } catch {
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  }

  const browser = await chromium.connectOverCDP(`http://localhost:${port}`);
  const context = browser.contexts()[0];

  return { browser, context, page: null, chromeProcess, cdpPort: port };
}

async function isLoggedIn(page, platform) {
  const config = PLATFORMS[platform];
  try {
    for (const sel of config.loginSelectors) {
      const visible = await page.locator(sel).first().isVisible({ timeout: 3000 }).catch(() => false);
      if (visible) return false;
    }
    return true;
  } catch { return false; }
}

async function login(platform, opts = {}) {
  const { headed = false } = opts;
  const config = PLATFORMS[platform];

  if (!config.requiresCDP && areCookiesFresh(platform)) {
    log(`Testing cached ${platform} session...`);
    const session = await launchBrowser({ headed: false, platform });
    const cookies = loadCookies(platform);
    await session.context.addCookies(cookies);
    const page = await session.context.newPage();

    try {
      await page.goto(config.feedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3000);
      if (await isLoggedIn(page, platform)) {
        log(`${platform} session valid`);
        session.page = page;
        return session;
      }
    } catch (e) { log(`Cookie test failed: ${e.message}`); }
    await session.browser.close();
  }

  log(`Opening ${config.name} for login...`);
  const session = await launchBrowser({ headed: true, platform });
  const page = await session.context.newPage();
  session.page = page;

  await page.goto(config.feedUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3000);

  if (await isLoggedIn(page, platform)) {
    log(`Already logged in to ${config.name}`);
    if (!config.requiresCDP) {
      const cookies = await session.context.cookies();
      saveCookies(platform, cookies);
    }
    return session;
  }

  console.error(`\n╔══════════════════════════════════════════════════╗`);
  console.error(`║  Please log in to ${config.name.padEnd(14)} in the browser   ║`);
  console.error(`║  You have 5 minutes...                           ║`);
  console.error(`╚══════════════════════════════════════════════════╝\n`);

  const timeout = 300000;
  const start = Date.now();
  while (Date.now() - start < timeout) {
    await page.waitForTimeout(3000);
    if (await isLoggedIn(page, platform)) {
      log('Login detected!');
      break;
    }
  }

  if (!(await isLoggedIn(page, platform))) {
    throw new Error(`Login timeout for ${config.name}`);
  }

  if (!config.requiresCDP) {
    await page.waitForTimeout(2000);
    const cookies = await session.context.cookies();
    saveCookies(platform, cookies);
  }

  return session;
}

function ensureOutputDir() {
  const dir = path.join(OUTPUT_DIR, new Date().toISOString().slice(0, 10));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function screenshot(page, outputDir, label) {
  const filename = `${label.replace(/[^a-z0-9]/gi, '-').toLowerCase()}.png`;
  const filepath = path.join(outputDir, filename);
  await page.screenshot({ path: filepath, fullPage: false });
  log(`Screenshot: ${filename}`);
  return filepath;
}

async function cleanup(session) {
  try { await session.browser.close(); } catch {}
  if (session.chromeProcess) {
    try { process.kill(-session.chromeProcess.pid); } catch {}
    try { execSync(`lsof -ti:${session.cdpPort} | xargs kill -9 2>/dev/null`); } catch {}
  }
}

// CLI entrypoint
if (require.main === module) {
  const platform = process.argv[2] || 'ubereats';
  const headed = process.argv.includes('--headed');
  login(platform, { headed: headed || true })
    .then(session => {
      log(`${platform} login successful!`);
      console.log(JSON.stringify({ success: true, platform }));
      return cleanup(session);
    })
    .catch(err => {
      console.log(JSON.stringify({ success: false, error: err.message }));
      process.exit(1);
    });
}

module.exports = {
  login, launchBrowser, saveCookies, loadCookies, areCookiesFresh,
  isLoggedIn, log, screenshot, ensureOutputDir, cleanup,
  DATA_DIR, OUTPUT_DIR, PLATFORMS,
};
