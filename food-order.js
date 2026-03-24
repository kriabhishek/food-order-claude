#!/usr/bin/env node

const path = require('path');
const fs = require('fs');
const { login, ensureOutputDir, screenshot, cleanup, log, PLATFORMS } = require('./session');

// ─── Adapter registry ────────────────────────────────────────────
const ADAPTERS = {
  ubereats: './platforms/ubereats.js',
  doordash: './platforms/doordash.js',
};

// ─── Arg parsing ─────────────────────────────────────────────────
function parseArgs() {
  const args = process.argv.slice(2);
  const parsed = { mode: 'help' };
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--platform':        parsed.platform = args[++i]; break;
      case '--mode':            parsed.mode = args[++i]; break;
      case '--cuisine':         parsed.cuisine = args[++i]; break;
      case '--budget':          parsed.budget = args[++i]; break;
      case '--sort':            parsed.sort = args[++i]; break;
      case '--restaurant-id':   parsed.restaurantId = args[++i]; break;
      case '--restaurant-name': parsed.restaurantName = args[++i]; break;
      case '--restaurant':      parsed.restaurantName = args[++i]; break;
      case '--query':           parsed.query = args[++i]; break;
      case '--item-id':         parsed.itemId = args[++i]; break;
      case '--item-name':       parsed.itemName = args[++i]; break;
      case '--qty':             parsed.qty = parseInt(args[++i]) || 1; break;
      case '--address':         parsed.address = args[++i]; break;
      case '--new-address':     parsed.newAddress = args[++i]; break;
      case '--headed':          parsed.headed = true; break;
    }
  }
  return parsed;
}

// ─── Get session + adapter ───────────────────────────────────────
async function getSession(platform, opts = {}) {
  const session = await login(platform, { headed: opts.headed || false });
  if (!session.page) {
    session.page = await session.context.newPage();
  }

  const config = PLATFORMS[platform];
  await session.page.goto(config.feedUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await session.page.waitForTimeout(5000);

  // Dismiss common overlays
  const overlaySelectors = ['button:has-text("Accept")', 'button:has-text("Got it")', 'button[aria-label="Close"]', 'button:has-text("Not now")'];
  for (const sel of overlaySelectors) {
    try { await session.page.locator(sel).first().click({ timeout: 1500 }); } catch {}
  }

  return session;
}

// ─── Mode: addresses ─────────────────────────────────────────────
async function modeAddresses(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  const session = await getSession(opts.platform, opts);
  try {
    const addresses = await adapter.getAddresses(session.page);
    console.log(JSON.stringify({ success: true, platform: opts.platform, addresses }));
  } finally {
    await cleanup(session);
  }
}

// ─── Mode: set-address ───────────────────────────────────────────
async function modeSetAddress(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  const session = await getSession(opts.platform, opts);
  try {
    const ok = await adapter.setAddress(session.page, { label: opts.address, newAddress: opts.newAddress });
    console.log(JSON.stringify({ success: ok, platform: opts.platform }));
  } finally {
    await cleanup(session);
  }
}

// ─── Mode: discover ──────────────────────────────────────────────
async function modeDiscover(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  const session = await getSession(opts.platform, opts);
  try {
    // Set address if provided
    if (opts.address || opts.newAddress) {
      await adapter.setAddress(session.page, { label: opts.address, newAddress: opts.newAddress });
    }
    const results = await adapter.searchRestaurants(session.page, {
      cuisine: opts.cuisine, budget: opts.budget, sort: opts.sort,
    });
    console.log(JSON.stringify({ success: true, platform: opts.platform, cuisine: opts.cuisine, results }));
  } finally {
    await cleanup(session);
  }
}

// ─── Mode: menu ──────────────────────────────────────────────────
async function modeMenu(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  const session = await getSession(opts.platform, opts);
  try {
    const items = await adapter.getMenu(session.page, {
      restaurantId: opts.restaurantId, restaurantName: opts.restaurantName,
    });
    console.log(JSON.stringify({ success: true, platform: opts.platform, items }));
  } finally {
    await cleanup(session);
  }
}

// ─── Mode: search-item ──────────────────────────────────────────
async function modeSearchItem(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  const session = await getSession(opts.platform, opts);
  try {
    if (opts.address || opts.newAddress) {
      await adapter.setAddress(session.page, { label: opts.address, newAddress: opts.newAddress });
    }
    const items = await adapter.searchItem(session.page, { query: opts.query, sort: opts.sort });
    console.log(JSON.stringify({ success: true, platform: opts.platform, query: opts.query, items }));
  } finally {
    await cleanup(session);
  }
}

// ─── Mode: compare (cross-platform) ─────────────────────────────
async function modeCompare(opts) {
  const compare = require('./compare');
  const results = await compare.run(opts);
  console.log(JSON.stringify(results));
}

// ─── Mode: add ───────────────────────────────────────────────────
async function modeAdd(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  const session = await getSession(opts.platform, opts);
  try {
    // Pre-check cart
    const preCar = await adapter.getCart(session.page);

    // Navigate to restaurant if needed
    if (opts.restaurantId || opts.restaurantName) {
      await adapter.openRestaurant(session.page, {
        restaurantId: opts.restaurantId, restaurantName: opts.restaurantName,
      });
    }

    const result = await adapter.addToCart(session.page, {
      itemId: opts.itemId, itemName: opts.itemName, qty: opts.qty || 1,
    });

    // Post-verify
    const postCart = await adapter.getCart(session.page);

    console.log(JSON.stringify({
      success: result.success,
      platform: opts.platform,
      item: result,
      verification: {
        preCartItems: preCar.items?.length || 0,
        postCartItems: postCart.items?.length || 0,
        postCart: postCart.items,
      },
    }));
  } finally {
    await cleanup(session);
  }
}

// ─── Mode: cart ──────────────────────────────────────────────────
async function modeCart(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  const session = await getSession(opts.platform, opts);
  try {
    const cart = await adapter.getCart(session.page);
    console.log(JSON.stringify({ success: true, platform: opts.platform, cart }));
  } finally {
    await cleanup(session);
  }
}

// ─── Mode: open ──────────────────────────────────────────────────
async function modeOpen(opts) {
  const adapter = require(ADAPTERS[opts.platform]);
  // Always headed for open mode
  const session = await login(opts.platform, { headed: true });
  if (!session.page) session.page = await session.context.newPage();
  try {
    await adapter.openRestaurant(session.page, {
      restaurantId: opts.restaurantId, restaurantName: opts.restaurantName,
    });
    console.log(JSON.stringify({ success: true, platform: opts.platform, note: 'Browser open — browse and order manually' }));
    // Don't close browser — let user interact
    log('Browser left open for manual use. Close when done.');
    await new Promise(r => setTimeout(r, 600000)); // 10 min timeout
  } finally {
    await cleanup(session);
  }
}

// ─── Mode dispatch ───────────────────────────────────────────────
const MODES = {
  addresses: modeAddresses,
  'set-address': modeSetAddress,
  discover: modeDiscover,
  menu: modeMenu,
  'search-item': modeSearchItem,
  compare: modeCompare,
  add: modeAdd,
  cart: modeCart,
  open: modeOpen,
};

(async () => {
  const opts = parseArgs();

  if (opts.mode === 'help' || !MODES[opts.mode]) {
    console.log(`Usage: node food-order.js --platform ubereats|doordash --mode <mode> [flags]

Modes:
  addresses        List saved delivery addresses
  set-address      Set delivery address (--address "label" | --new-address "text")
  discover         Find restaurants (--cuisine greek --budget $$ --sort rating)
  menu             Get restaurant menu (--restaurant-id X | --restaurant-name "Nick the Greek")
  search-item      Search for a dish (--query "chicken gyro" --sort price)
  compare          Cross-platform comparison (--query "chicken gyro" [--restaurant "Nick the Greek"])
  add              Add item to cart (--item-id X | --item-name "Chicken Gyro" --qty 1)
  cart             Show current cart
  open             Open restaurant in browser (--restaurant-id X | --restaurant-name "Nick the Greek")

Flags:
  --platform       ubereats | doordash (required for most modes)
  --address        Saved address label to use
  --new-address    New address text to set
  --headed         Run browser in visible mode`);
    process.exit(0);
  }

  // Validate platform
  if (opts.mode !== 'compare' && !opts.platform) {
    console.error(JSON.stringify({ success: false, error: 'Missing --platform (ubereats or doordash)' }));
    process.exit(1);
  }
  if (opts.platform && !ADAPTERS[opts.platform]) {
    console.error(JSON.stringify({ success: false, error: `Unknown platform "${opts.platform}". Use: ubereats, doordash` }));
    process.exit(1);
  }

  try {
    await MODES[opts.mode](opts);
  } catch (e) {
    console.log(JSON.stringify({ success: false, error: e.message }));
    process.exit(1);
  }
})();
