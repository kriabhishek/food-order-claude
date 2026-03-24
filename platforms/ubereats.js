/**
 * Uber Eats Playwright Adapter
 *
 * APIs: REST at _p/api/ — getFeedV1 (restaurants), getCatalogPresentationV2 (menus)
 * Address: base64-encoded pl= param or address modal
 * Bot detection: Cloudflare (moderate) — Chrome channel sufficient
 * Login: NOT required for browsing, required for cart
 */

const { log, screenshot, ensureOutputDir } = require('../session');

const BASE_URL = 'https://www.ubereats.com';
const FEED_URL = `${BASE_URL}/feed?diningMode=DELIVERY`;

// ─── Address Management ──────────────────────────────────────────

async function getAddresses(page) {
  log('Getting saved Uber Eats addresses...');
  try {
    // Click the address bar at top of page
    await page.locator('[data-testid="address-selector"], [data-testid="location-typeahead-input"], [class*="AddressSelector"], header [role="button"]').first().click({ timeout: 5000 });
    await page.waitForTimeout(2000);

    // Scrape saved addresses from dropdown
    const addresses = await page.evaluate(() => {
      const results = [];
      // UE shows saved addresses in a dropdown/list
      const items = document.querySelectorAll('[data-testid*="address"], [class*="SavedAddress"], [role="option"], [role="listitem"]');
      items.forEach(el => {
        const text = el.textContent?.trim();
        if (text && text.length > 5 && text.length < 200) {
          const parts = text.split('\n').map(s => s.trim()).filter(Boolean);
          if (parts.length >= 1) {
            results.push({ label: parts[0], detail: parts.slice(1).join(', ') || parts[0] });
          }
        }
      });
      return results;
    });

    // Close dropdown
    await page.keyboard.press('Escape');
    return addresses;
  } catch (e) {
    log(`getAddresses failed: ${e.message?.substring(0, 50)}`);
    return [];
  }
}

async function setAddress(page, opts = {}) {
  const { label, newAddress } = opts;
  log(`Setting address: ${label || newAddress}`);

  try {
    // Click address bar
    const addressBar = page.locator('[data-testid="address-selector"], [data-testid="location-typeahead-input"], header [role="button"]').first();
    await addressBar.click({ timeout: 5000 });
    await page.waitForTimeout(2000);

    if (label) {
      // Select saved address by label
      await page.locator(`text=${label}`).first().click({ timeout: 3000 });
    } else if (newAddress) {
      // Type new address into search
      const input = page.locator('input[placeholder*="address"], input[placeholder*="Enter delivery address"], input[type="text"]').first();
      await input.fill(newAddress);
      await page.waitForTimeout(2000);
      // Click first autocomplete result
      await page.locator('[data-testid*="suggestion"], [role="option"], [class*="suggestion"]').first().click({ timeout: 5000 });
    }

    await page.waitForTimeout(3000);
    // Confirm address if there's a confirm/save button
    try { await page.locator('button:has-text("Save"), button:has-text("Done"), button:has-text("Confirm")').first().click({ timeout: 2000 }); } catch {}
    await page.waitForTimeout(2000);

    log('Address set');
    return true;
  } catch (e) {
    log(`setAddress failed: ${e.message?.substring(0, 50)}`);
    return false;
  }
}

// ─── Restaurant Discovery ────────────────────────────────────────

async function searchRestaurants(page, { cuisine, budget, sort = 'rating' } = {}) {
  log(`Discovering restaurants: cuisine=${cuisine}, budget=${budget}`);
  const outputDir = ensureOutputDir();

  let apiData = null;
  page.on('response', async resp => {
    if (resp.url().includes('getFeedV1') && resp.status() === 200) {
      try { apiData = await resp.json(); } catch {}
    }
  });

  // If cuisine provided, use search; otherwise browse feed
  if (cuisine) {
    // Click search icon/bar and type cuisine
    try {
      const searchTriggers = ['[data-testid="search-icon"]', 'a[href*="/search"]', 'input[placeholder*="search"]', 'button[aria-label="Search"]'];
      for (const sel of searchTriggers) {
        try {
          const el = page.locator(sel).first();
          if (await el.isVisible({ timeout: 2000 })) { await el.click(); break; }
        } catch {}
      }
      await page.waitForTimeout(1500);

      const searchInput = page.locator('input[placeholder*="search"], input[placeholder*="Search"], input[type="search"]').first();
      await searchInput.fill(cuisine);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(5000);
    } catch (e) {
      log(`Search failed, trying URL: ${e.message?.substring(0, 40)}`);
      await page.goto(`${BASE_URL}/search?q=${encodeURIComponent(cuisine)}&diningMode=DELIVERY`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(5000);
    }
  } else {
    await page.goto(FEED_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(5000);
  }

  await screenshot(page, outputDir, `ue-discover-${cuisine || 'feed'}`);

  // Parse from API
  let restaurants = parseRestaurantsFromApi(apiData);

  // Fallback: DOM scrape
  if (restaurants.length === 0) {
    log('API empty, falling back to DOM scrape');
    restaurants = await scrapeRestaurantsFromDom(page);
  }

  // Apply filters
  if (budget) {
    restaurants = restaurants.filter(r => r.priceLevel === budget || !r.priceLevel);
  }

  // Sort
  if (sort === 'rating') {
    restaurants.sort((a, b) => (b.rating || 0) - (a.rating || 0));
  } else if (sort === 'price') {
    restaurants.sort((a, b) => (a.deliveryFee || 0) - (b.deliveryFee || 0));
  }

  return restaurants.slice(0, 15);
}

function parseRestaurantsFromApi(data) {
  if (!data) return [];
  const results = [];

  function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    // Look for store/restaurant objects
    if (obj.uuid && obj.title && (obj.rating || obj.userRating)) {
      results.push({
        name: obj.title || obj.name,
        id: obj.uuid,
        rating: obj.rating?.ratingValue || obj.userRating || null,
        reviewCount: obj.rating?.reviewCount || null,
        priceLevel: obj.priceBucket || obj.priceRange || null,
        deliveryFee: parseFloat(obj.deliveryFee?.replace(/[^0-9.]/g, '')) || 0,
        deliveryTime: obj.etaRange?.text || obj.deliveryTime || null,
        cuisineTypes: obj.cuisineList || obj.categories || [],
        imageUrl: obj.imageUrl || obj.heroImageUrl || null,
      });
      return;
    }
    if (Array.isArray(obj)) obj.forEach(walk);
    else Object.values(obj).forEach(walk);
  }

  walk(data);
  // Dedupe by id
  const seen = new Set();
  return results.filter(r => { if (seen.has(r.id)) return false; seen.add(r.id); return true; });
}

async function scrapeRestaurantsFromDom(page) {
  return page.evaluate(() => {
    const results = [];
    // UE uses store-card test IDs and various card layouts
    const cards = document.querySelectorAll('[data-testid*="store-card"], [class*="StoreCard"], article, [role="listitem"]');

    cards.forEach(card => {
      const text = card.textContent || '';
      // Filter out non-restaurant cards
      if (text.length < 20 || text.length > 1000) return;

      const nameEl = card.querySelector('h3, h2, [data-testid*="store-name"], [class*="StoreName"]');
      const name = nameEl?.textContent?.trim();
      if (!name) return;

      // Rating: "4.7 (2.1k+ ratings)" or "4.7"
      const ratingMatch = text.match(/(\d\.\d)\s*(?:\(|·)/);
      const rating = ratingMatch ? parseFloat(ratingMatch[1]) : null;

      // Delivery time: "25-35 min"
      const timeMatch = text.match(/(\d+[-–]\d+\s*min)/);
      const deliveryTime = timeMatch ? timeMatch[1] : null;

      // Price: "$", "$$", "$$$"
      const priceMatch = text.match(/(\$+)/);
      const priceLevel = priceMatch ? priceMatch[1] : null;

      // Delivery fee: "$0.99 delivery" or "Free delivery"
      const feeMatch = text.match(/\$(\d+\.?\d*)\s*delivery/i);
      const deliveryFee = feeMatch ? parseFloat(feeMatch[1]) : text.includes('Free delivery') ? 0 : null;

      // Link/ID
      const link = card.querySelector('a')?.href;
      const idMatch = link?.match(/\/store\/[^/]+\/([^/?]+)/);

      results.push({
        name,
        id: idMatch?.[1] || null,
        rating,
        reviewCount: null,
        priceLevel,
        deliveryFee,
        deliveryTime,
        cuisineTypes: [],
        imageUrl: card.querySelector('img')?.src || null,
        link,
      });
    });

    return results.filter(r => r.name);
  });
}

// ─── Menu ────────────────────────────────────────────────────────

async function getMenu(page, { restaurantId, restaurantName } = {}) {
  log(`Getting menu for: ${restaurantName || restaurantId}`);
  const outputDir = ensureOutputDir();

  let catalogData = null;
  page.on('response', async resp => {
    if (resp.url().includes('getCatalogPresentationV2') && resp.status() === 200) {
      try { catalogData = await resp.json(); } catch {}
    }
  });

  // Navigate to restaurant
  if (restaurantId) {
    await page.goto(`${BASE_URL}/store/${restaurantId}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } else if (restaurantName) {
    // Search for restaurant by name
    await page.goto(`${BASE_URL}/search?q=${encodeURIComponent(restaurantName)}&diningMode=DELIVERY`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);
    // Click first restaurant result
    try { await page.locator('a[href*="/store/"]').first().click({ timeout: 5000 }); } catch {}
  }

  await page.waitForTimeout(5000);
  await screenshot(page, outputDir, `ue-menu-${restaurantName || restaurantId}`);

  // Parse menu from API
  let items = parseMenuFromApi(catalogData);

  // Fallback: DOM
  if (items.length === 0) {
    items = await scrapeMenuFromDom(page);
  }

  return items;
}

function parseMenuFromApi(data) {
  if (!data) return [];
  const items = [];

  function walk(obj) {
    if (!obj || typeof obj !== 'object') return;
    if (obj.title && (obj.price || obj.itemDescription !== undefined) && obj.uuid) {
      items.push({
        name: obj.title,
        id: obj.uuid,
        price: obj.price ? (obj.price / 100).toFixed(2) : null,
        description: obj.itemDescription || '',
        category: obj.classification?.displayName || '',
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
    // Menu items typically have price + name in a card
    const cards = document.querySelectorAll('[data-testid*="menu-item"], [class*="MenuItem"], [role="button"]');

    cards.forEach(card => {
      const text = card.textContent || '';
      if (text.length < 5 || text.length > 500) return;

      const priceMatch = text.match(/\$(\d+\.?\d{0,2})/);
      if (!priceMatch) return;

      const price = priceMatch[1];
      // Name is usually the first meaningful text
      const lines = text.split('\n').map(s => s.trim()).filter(s => s.length > 2 && !s.startsWith('$'));
      const name = lines[0];
      const description = lines.slice(1).join(' ').substring(0, 100);

      if (name) {
        items.push({ name, id: null, price, description, category: '', imageUrl: null });
      }
    });

    return items;
  });
}

// ─── Item Search ─────────────────────────────────────────────────

async function searchItem(page, { query, sort = 'price' } = {}) {
  log(`Searching Uber Eats for: ${query}`);
  const outputDir = ensureOutputDir();

  // Navigate to search
  await page.goto(`${BASE_URL}/search?q=${encodeURIComponent(query)}&diningMode=DELIVERY`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(5000);

  // Try to click "Menu Items" or "Items" tab if it exists
  try { await page.locator('button:has-text("Menu Items"), button:has-text("Items"), [role="tab"]:has-text("Items")').first().click({ timeout: 3000 }); await page.waitForTimeout(3000); } catch {}

  await screenshot(page, outputDir, `ue-search-${query}`);

  // Scrape item results (search results are typically DOM-rendered)
  const items = await page.evaluate(() => {
    const results = [];
    const cards = document.querySelectorAll('[data-testid*="menu-item"], [class*="MenuItem"], article, [role="listitem"]');

    cards.forEach(card => {
      const text = card.textContent || '';
      if (text.length < 10 || text.length > 500) return;

      const priceMatch = text.match(/\$(\d+\.?\d{0,2})/);
      if (!priceMatch) return;

      const price = parseFloat(priceMatch[1]);
      const lines = text.split('\n').map(s => s.trim()).filter(s => s.length > 2 && !s.startsWith('$'));

      // Try to extract restaurant name (usually after item name)
      const link = card.querySelector('a')?.href || '';
      const storeMatch = link.match(/\/store\/([^/]+)/);

      results.push({
        name: lines[0] || '',
        id: null,
        price,
        restaurant: lines[1] || storeMatch?.[1]?.replace(/-/g, ' ') || '',
        restaurantId: storeMatch?.[1] || null,
        rating: null,
        deliveryFee: null,
        link,
      });
    });

    return results;
  });

  // Sort
  if (sort === 'price') items.sort((a, b) => a.price - b.price);
  else if (sort === 'rating') items.sort((a, b) => (b.rating || 0) - (a.rating || 0));

  return items.slice(0, 15);
}

// ─── Cart Operations ─────────────────────────────────────────────

async function addToCart(page, { restaurantId, itemId, itemName, qty = 1 } = {}) {
  log(`Adding to UE cart: ${itemName || itemId} x${qty}`);

  // Find the item on the page
  let added = false;
  const itemSelectors = itemId
    ? [`[data-testid*="${itemId}"]`, `[id*="${itemId}"]`]
    : [`text="${itemName}"`, `button:has-text("${itemName}")`, `div:has-text("${itemName}")`];

  for (const sel of itemSelectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.isVisible({ timeout: 2000 })) {
        await el.click();
        await page.waitForTimeout(2000);

        // Handle customization modal — click "Add to order" without changing defaults
        try {
          await page.locator('button:has-text("Add to order"), button:has-text("Add to cart"), button[data-testid*="add-to-cart"]').first().click({ timeout: 3000 });
          added = true;
        } catch {
          // Maybe item was added directly on click
          added = true;
        }
        break;
      }
    } catch {}
  }

  if (!added) return { success: false, error: 'Could not find item on page' };

  // Handle qty > 1
  for (let i = 1; i < qty; i++) {
    try { await page.locator('button[aria-label*="Increase"], button:has-text("+")').last().click({ timeout: 2000 }); await page.waitForTimeout(500); } catch {}
  }

  await page.waitForTimeout(2000);
  return { success: true, itemName, qty };
}

async function getCart(page) {
  log('Getting Uber Eats cart...');

  // Click cart icon
  try { await page.locator('[data-testid*="cart"], a[href*="/cart"], button[aria-label*="cart"], [class*="Cart"]').first().click({ timeout: 5000 }); } catch {}
  await page.waitForTimeout(3000);

  const cart = await page.evaluate(() => {
    const items = [];
    const cartItems = document.querySelectorAll('[data-testid*="cart-item"], [class*="CartItem"], [class*="cart-item"]');

    cartItems.forEach(el => {
      const text = el.textContent || '';
      const priceMatch = text.match(/\$(\d+\.?\d{0,2})/);
      const qtyMatch = text.match(/×\s*(\d+)/) || text.match(/(\d+)\s*×/);
      const lines = text.split('\n').map(s => s.trim()).filter(s => s.length > 2 && !s.startsWith('$'));

      items.push({
        name: lines[0] || '',
        qty: qtyMatch ? parseInt(qtyMatch[1]) : 1,
        price: priceMatch ? priceMatch[1] : null,
      });
    });

    // Total
    const totalMatch = document.body.innerText.match(/(?:Subtotal|Total)[:\s]*\$(\d+\.?\d{0,2})/i);

    return {
      items: items.filter(i => i.name),
      subtotal: totalMatch ? totalMatch[1] : null,
    };
  });

  return cart;
}

// ─── Navigation ──────────────────────────────────────────────────

async function openRestaurant(page, { restaurantId, restaurantName } = {}) {
  if (restaurantId) {
    await page.goto(`${BASE_URL}/store/${restaurantId}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } else if (restaurantName) {
    await page.goto(`${BASE_URL}/search?q=${encodeURIComponent(restaurantName)}&diningMode=DELIVERY`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);
    try { await page.locator('a[href*="/store/"]').first().click({ timeout: 5000 }); } catch {}
  }
  await page.waitForTimeout(3000);
  log(`Opened restaurant: ${restaurantName || restaurantId}`);
}

module.exports = {
  name: 'ubereats',
  baseUrl: BASE_URL,
  requiresCDP: false,
  getAddresses,
  setAddress,
  searchRestaurants,
  getMenu,
  searchItem,
  addToCart,
  getCart,
  openRestaurant,
};
