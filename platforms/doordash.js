/**
 * DoorDash Playwright Adapter
 *
 * APIs: GraphQL at /graphql — homePageFacetFeed (restaurants), categorySearch (menus)
 * Address: GraphQL mutation addConsumerAddressV2
 * Bot detection: Heavy Cloudflare — requires CDP mode (real Chrome)
 * Login: NOT required for browsing, required for cart
 * Fallback: Menu data in __next_f variable (Next.js SSR)
 */

const { log, screenshot, ensureOutputDir } = require('../session');

const BASE_URL = 'https://www.doordash.com';

// ─── Smart Wait (replaces static waitForTimeout) ────────────────
// Waits until a condition is true OR max timeout, whichever comes first.
// Returns as soon as content appears — no wasted idle time.
async function waitForContent(page, checkFn, maxMs = 3000, pollMs = 200) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const ready = await page.evaluate(checkFn);
      if (ready) return true;
    } catch {}
    await page.waitForTimeout(pollMs);
  }
  return false;
}

// Wait for store/menu content to appear (price patterns or store name)
async function waitForPageContent(page, maxMs = 4000) {
  return waitForContent(page, () => {
    const text = document.body?.innerText || '';
    return text.length > 500 && (/\$\d+\.\d{2}/.test(text) || /\d\.\d.*\(\d+/.test(text));
  }, maxMs);
}

// ─── GraphQL Response Collector ──────────────────────────────────

function createGqlCollector(page) {
  const responses = {};
  page.on('response', async resp => {
    if (resp.url().includes('/graphql') && resp.status() === 200) {
      try {
        const data = await resp.json();
        if (data?.data) {
          const opName = Object.keys(data.data)[0];
          if (opName) responses[opName] = data.data[opName];
        }
      } catch {}
    }
  });
  return responses;
}

// ─── Address Management ──────────────────────────────────────────

async function getAddresses(page) {
  log('Getting saved DoorDash addresses...');
  try {
    // Click address bar at top
    await page.locator('[data-testid*="address"], [class*="AddressSelector"], [aria-label*="address"], header button').first().click({ timeout: 5000 });
    await waitForContent(page, () => document.querySelectorAll('[role="option"], [role="listitem"]').length > 0, 2000);

    const addresses = await page.evaluate(() => {
      const results = [];
      const items = document.querySelectorAll('[data-testid*="saved-address"], [role="option"], [role="listitem"], [class*="AddressItem"]');
      items.forEach(el => {
        const text = el.textContent?.trim();
        if (text && text.length > 5 && text.length < 200) {
          const parts = text.split('\n').map(s => s.trim()).filter(Boolean);
          results.push({ label: parts[0], detail: parts.slice(1).join(', ') || parts[0] });
        }
      });
      return results;
    });

    await page.keyboard.press('Escape');
    return addresses;
  } catch (e) {
    log(`getAddresses failed: ${e.message?.substring(0, 50)}`);
    return [];
  }
}

async function setAddress(page, opts = {}) {
  const { label, newAddress } = opts;
  log(`Setting DoorDash address: ${label || newAddress}`);

  try {
    // Click address bar
    await page.locator('[data-testid*="address"], [class*="AddressSelector"], header button').first().click({ timeout: 3000 });
    await waitForContent(page, () => document.querySelectorAll('[role="option"], input[type="text"]').length > 0, 2000);

    if (label) {
      await page.locator(`text=${label}`).first().click({ timeout: 3000 });
    } else if (newAddress) {
      const input = page.locator('input[placeholder*="address"], input[placeholder*="Address"], input[type="text"]').first();
      await input.fill(newAddress);
      await waitForContent(page, () => document.querySelectorAll('[data-testid*="suggestion"], [role="option"]').length > 0, 3000);
      await page.locator('[data-testid*="suggestion"], [role="option"], [class*="suggestion"]').first().click({ timeout: 3000 });
    }

    await page.waitForTimeout(500);
    try { await page.locator('button:has-text("Save"), button:has-text("Done"), button:has-text("Confirm")').first().click({ timeout: 2000 }); } catch {}
    await page.waitForTimeout(500);

    log('Address set');
    return true;
  } catch (e) {
    log(`setAddress failed: ${e.message?.substring(0, 50)}`);
    return false;
  }
}

// ─── Restaurant Discovery ────────────────────────────────────────

async function searchRestaurants(page, { cuisine, budget, sort = 'rating' } = {}) {
  log(`Discovering DoorDash restaurants: cuisine=${cuisine}, budget=${budget}`);
  const outputDir = ensureOutputDir();
  const gql = createGqlCollector(page);

  if (cuisine) {
    await page.goto(`${BASE_URL}/search/store/${encodeURIComponent(cuisine)}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } else {
    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  }
  await waitForContent(page, () => document.querySelectorAll('a[href*="/store/"]').length > 2, 4000);

  // Dismiss cookie/promo overlays
  try { await page.locator('button:has-text("Accept"), button:has-text("Got it"), button[aria-label="Close"]').first().click({ timeout: 2000 }); } catch {}

  await screenshot(page, outputDir, `dd-discover-${cuisine || 'feed'}`);

  // Parse from GraphQL
  let restaurants = parseRestaurantsFromGql(gql);

  // Fallback: DOM scrape
  if (restaurants.length === 0) {
    log('GraphQL empty, falling back to DOM');
    restaurants = await scrapeRestaurantsFromDom(page);
  }

  // Fallback: __next_f data
  if (restaurants.length === 0) {
    log('DOM empty, trying __next_f data');
    restaurants = await scrapeFromNextData(page);
  }

  if (budget) {
    restaurants = restaurants.filter(r => r.priceLevel === budget || !r.priceLevel);
  }

  if (sort === 'rating') restaurants.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  else if (sort === 'price') restaurants.sort((a, b) => (a.deliveryFee || 0) - (b.deliveryFee || 0));

  return restaurants.slice(0, 15);
}

function parseRestaurantsFromGql(gql) {
  const results = [];
  const feed = gql.homePageFacetFeed || gql.searchFeed || gql.storeSearch;
  if (!feed) return results;

  function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (obj.name && (obj.storeId || obj.id) && (obj.averageRating !== undefined || obj.displayDeliveryFee !== undefined)) {
      results.push({
        name: obj.name,
        id: String(obj.storeId || obj.id),
        rating: obj.averageRating || null,
        reviewCount: obj.numRatings || obj.numRatingsDisplayString || null,
        priceLevel: obj.priceRange || obj.priceRangeDisplayString || null,
        deliveryFee: parseFloat(String(obj.displayDeliveryFee || '0').replace(/[^0-9.]/g, '')) || 0,
        deliveryTime: obj.asapMinutesRange?.[0] ? `${obj.asapMinutesRange[0]}-${obj.asapMinutesRange[1]} min` : obj.deliveryTime || null,
        cuisineTypes: obj.tags || obj.merchantCategories || [],
        imageUrl: obj.coverImgUrl || obj.headerImgUrl || null,
      });
      return;
    }
    if (Array.isArray(obj)) obj.forEach(walk);
    else Object.values(obj).forEach(walk);
  }

  walk(feed);
  const seen = new Set();
  return results.filter(r => { if (seen.has(r.id)) return false; seen.add(r.id); return true; });
}

async function scrapeRestaurantsFromDom(page) {
  return page.evaluate(() => {
    const results = [];
    const seen = new Set();

    // Strategy: find all store links, then walk up to find the card with text
    // DoorDash renders store cards where the text lives in deeply nested elements
    // but the a[href*="/store/"] links contain the store ID in the URL
    document.querySelectorAll('a[href*="/store/"]').forEach(a => {
      const href = a.getAttribute('href') || '';
      // Extract store ID from href like /store/24292001?cursor=...
      const idMatch = href.match(/\/store\/(\d+)/);
      if (!idMatch) return;
      const storeId = idMatch[1];
      if (seen.has(storeId)) return;

      // Get text from this link or its parent card
      const text = a.innerText?.trim() || '';
      if (text.length < 10) return; // Skip links without visible text
      seen.add(storeId);

      const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
      const name = lines[0];
      if (!name || name.length < 2) return;

      // Parse rating like "4.7" from lines
      const ratingLine = lines.find(l => /^\d\.\d$/.test(l));
      const rating = ratingLine ? parseFloat(ratingLine) : null;

      // Parse review count like "(2k+)" or "(100+)"
      const reviewLine = lines.find(l => /^\(\d+[k+]*\+?\)$/.test(l));
      const reviewCount = reviewLine || null;

      // Parse delivery time like "22 min"
      const timeLine = lines.find(l => /^\d+\s*min$/.test(l));
      const deliveryTime = timeLine || null;

      // Parse distance like "0.6 mi"
      const distLine = lines.find(l => /^\d+\.?\d*\s*mi$/.test(l));

      // Parse promos like "$5 off on $20+", "Buy 1, get 1 free"
      const promoLine = lines.find(l => /off|free|%/i.test(l)) || null;

      results.push({
        name,
        id: storeId,
        rating,
        reviewCount,
        priceLevel: null,
        deliveryFee: null,
        deliveryTime,
        distance: distLine || null,
        promo: promoLine,
        cuisineTypes: [],
        imageUrl: a.querySelector('img')?.src || null,
        link: href,
      });
    });

    return results;
  });
}

async function scrapeFromNextData(page) {
  return page.evaluate(() => {
    const results = [];
    try {
      // DoorDash embeds data in __next_f push calls
      if (window.__next_f) {
        const str = window.__next_f.map(arr => arr[1]).join('');
        // Look for store objects in the serialized data
        const storeRegex = /"name":"([^"]+)"[^}]*"averageRating":(\d+\.?\d*)/g;
        let match;
        while ((match = storeRegex.exec(str)) !== null) {
          results.push({
            name: match[1],
            id: null,
            rating: parseFloat(match[2]),
            reviewCount: null,
            priceLevel: null,
            deliveryFee: null,
            deliveryTime: null,
            cuisineTypes: [],
            imageUrl: null,
          });
        }
      }
    } catch {}
    return results;
  });
}

// ─── Menu ────────────────────────────────────────────────────────

async function getMenu(page, { restaurantId, restaurantName } = {}) {
  log(`Getting DoorDash menu for: ${restaurantName || restaurantId}`);
  const outputDir = ensureOutputDir();
  const gql = createGqlCollector(page);

  if (restaurantId) {
    await page.goto(`${BASE_URL}/store/${restaurantId}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } else if (restaurantName) {
    await page.goto(`${BASE_URL}/search/store/${encodeURIComponent(restaurantName)}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForContent(page, () => document.querySelectorAll('a[href*="/store/"]').length > 0, 3000);
    try { await page.locator('a[href*="/store/"]').first().click({ timeout: 3000 }); } catch {}
  }

  await waitForPageContent(page, 4000);
  await screenshot(page, outputDir, `dd-menu-${restaurantName || restaurantId}`);

  // Parse menu from GraphQL
  let items = parseMenuFromGql(gql);

  // Fallback: DOM
  if (items.length === 0) {
    items = await scrapeMenuFromDom(page);
  }

  return items;
}

function parseMenuFromGql(gql) {
  const items = [];
  const data = gql.categorySearch || gql.storeCatalog || gql.storeMenuItems;
  if (!data) return items;

  function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (obj.name && obj.displayPrice !== undefined && (obj.id || obj.itemId)) {
      items.push({
        name: obj.name,
        id: String(obj.id || obj.itemId),
        price: String(obj.displayPrice || obj.price || '').replace(/[^0-9.]/g, ''),
        description: obj.description || '',
        category: obj.categoryName || '',
        imageUrl: obj.imageUrl || null,
      });
      return;
    }
    if (Array.isArray(obj)) obj.forEach(walk);
    else Object.values(obj).forEach(walk);
  }

  walk(data);
  return items;
}

async function scrapeMenuFromDom(page) {
  return page.evaluate(() => {
    const items = [];

    // Strategy: scan body text line-by-line for item name + price patterns
    // This is more reliable than card-based selectors on DoorDash
    const body = document.body.innerText;
    const lines = body.split('\n').filter(l => l.trim());

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      // Look for price pattern on next few lines after an item name
      if (/^\$\d+\.\d{2}$/.test(line)) {
        // Found a price — look backwards for the item name
        const nameLine = lines[i - 1]?.trim();
        if (nameLine && nameLine.length > 2 && nameLine.length < 100 && !/^\$/.test(nameLine) && !/^\d+%/.test(nameLine)) {
          // Check for rating/percentage line after price
          const ratingLine = lines[i + 1]?.trim() || '';
          const ratingMatch = ratingLine.match(/(\d+)%\s*\((\d+)\)/);
          items.push({
            name: nameLine,
            id: null,
            price: line.replace('$', ''),
            description: '',
            category: '',
            rating: ratingMatch ? `${ratingMatch[1]}% (${ratingMatch[2]})` : null,
            imageUrl: null,
          });
        }
      }
    }

    // Dedupe by name
    const seen = new Set();
    return items.filter(i => {
      if (seen.has(i.name)) return false;
      seen.add(i.name);
      return true;
    });
  });
}

// ─── Item Search ─────────────────────────────────────────────────

async function searchItem(page, { query, sort = 'price' } = {}) {
  log(`Searching DoorDash for: ${query}`);
  const outputDir = ensureOutputDir();

  await page.goto(`${BASE_URL}/search/store/${encodeURIComponent(query)}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForContent(page, () => document.querySelectorAll('a[href*="/store/"]').length > 0, 4000);

  // Try Items tab
  try { await page.locator('button:has-text("Items"), [role="tab"]:has-text("Items")').first().click({ timeout: 2000 }); await waitForPageContent(page, 2000); } catch {}

  await screenshot(page, outputDir, `dd-search-${query}`);

  const items = await page.evaluate(() => {
    const results = [];
    const cards = document.querySelectorAll('[data-testid*="MenuItem"], article, [role="listitem"], a[href*="/store/"]');

    cards.forEach(card => {
      const text = card.textContent || '';
      if (text.length < 10 || text.length > 500) return;

      const priceMatch = text.match(/\$(\d+\.?\d{0,2})/);
      if (!priceMatch) return;

      const lines = text.split('\n').map(s => s.trim()).filter(s => s.length > 2 && !s.startsWith('$'));
      const link = card.closest('a')?.href || card.querySelector('a')?.href;
      const storeMatch = link?.match(/\/store\/([^/]+)\/(\d+)/);

      results.push({
        name: lines[0] || '',
        id: null,
        price: parseFloat(priceMatch[1]),
        restaurant: storeMatch?.[1]?.replace(/-/g, ' ') || lines[1] || '',
        restaurantId: storeMatch?.[2] || null,
        rating: null,
        deliveryFee: null,
        link,
      });
    });

    return results;
  });

  if (sort === 'price') items.sort((a, b) => a.price - b.price);
  return items.slice(0, 15);
}

// ─── Cart Operations ─────────────────────────────────────────────

async function addToCart(page, { restaurantId, itemId, itemName, qty = 1 } = {}) {
  log(`Adding to DD cart: ${itemName || itemId} x${qty}`);

  const selectors = itemName
    ? [`text="${itemName}"`, `button:has-text("${itemName}")`, `div:has-text("${itemName}")`]
    : [`[data-testid*="${itemId}"]`];

  let added = false;
  for (const sel of selectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.isVisible({ timeout: 2000 })) {
        await el.click();
        await page.waitForTimeout(500);
        try {
          await page.locator('button:has-text("Add to Cart"), button:has-text("Add to Order"), button[data-testid*="add"]').first().click({ timeout: 3000 });
          added = true;
        } catch { added = true; }
        break;
      }
    } catch {}
  }

  if (!added) return { success: false, error: 'Could not find item' };

  for (let i = 1; i < qty; i++) {
    try { await page.locator('button[aria-label*="Increase"], button:has-text("+")').last().click({ timeout: 2000 }); await page.waitForTimeout(300); } catch {}
  }

  await page.waitForTimeout(500);
  return { success: true, itemName, qty };
}

async function getCart(page) {
  log('Getting DoorDash cart...');
  try { await page.locator('[data-testid*="cart"], button[aria-label*="cart"], a[href*="/cart"]').first().click({ timeout: 3000 }); } catch {}
  await waitForContent(page, () => document.body.innerText.includes('Subtotal') || document.body.innerText.includes('Cart'), 3000);

  return page.evaluate(() => {
    const items = [];
    const cartEls = document.querySelectorAll('[data-testid*="cart-item"], [class*="CartItem"]');

    cartEls.forEach(el => {
      const text = el.textContent || '';
      const priceMatch = text.match(/\$(\d+\.?\d{0,2})/);
      const qtyMatch = text.match(/×\s*(\d+)/) || text.match(/(\d+)\s*×/);
      const lines = text.split('\n').map(s => s.trim()).filter(s => s.length > 2 && !s.startsWith('$'));

      items.push({ name: lines[0] || '', qty: qtyMatch ? parseInt(qtyMatch[1]) : 1, price: priceMatch?.[1] || null });
    });

    const totalMatch = document.body.innerText.match(/(?:Subtotal|Total)[:\s]*\$(\d+\.?\d{0,2})/i);
    return { items: items.filter(i => i.name), subtotal: totalMatch?.[1] || null };
  });
}

// ─── Navigation ──────────────────────────────────────────────────

async function openRestaurant(page, { restaurantId, restaurantName } = {}) {
  if (restaurantId) {
    await page.goto(`${BASE_URL}/store/${restaurantId}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } else if (restaurantName) {
    await page.goto(`${BASE_URL}/search/store/${encodeURIComponent(restaurantName)}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForContent(page, () => document.querySelectorAll('a[href*="/store/"]').length > 0, 3000);
    try { await page.locator('a[href*="/store/"]').first().click({ timeout: 3000 }); } catch {}
  }
  await waitForPageContent(page, 3000);
  log(`Opened restaurant: ${restaurantName || restaurantId}`);
}

module.exports = {
  name: 'doordash',
  baseUrl: BASE_URL,
  requiresCDP: true,
  getAddresses,
  setAddress,
  searchRestaurants,
  getMenu,
  searchItem,
  addToCart,
  getCart,
  openRestaurant,
};
