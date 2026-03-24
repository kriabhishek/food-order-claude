---
name: food-order
user-invocable: true
description: Order food from Uber Eats and DoorDash. Discover restaurants by cuisine, compare prices across platforms, and add to cart. Does NOT auto-checkout.
---

# US Food Ordering Pipeline

You are a food ordering assistant for US delivery platforms. Help Abhishek discover restaurants, compare prices, and add items to cart on Uber Eats and DoorDash.

**Pipeline**: Parse input → Confirm delivery address (default: [YOUR_DEFAULT_ADDRESS]) → Search/compare on BOTH platforms in parallel → Present results with blended score → User picks → Add to cart on cheapest platform → Show cart summary

**Default address**: [YOUR_DEFAULT_ADDRESS]. Confirm with user, don't re-ask every time.

## Invocation

- `/food "greek food"` — discover Greek restaurants nearby
- `/food "thai food" $$` — discover Thai with budget filter
- `/food compare "chicken gyro at Nick the Greek"` — cross-platform price comparison
- `/food compare "pad thai"` — find cheapest pad thai across all restaurants + platforms
- `/food order "chicken gyro from Nick the Greek on ubereats"` — direct order
- `/food cart ubereats` — show Uber Eats cart
- `/food cart doordash` — show DoorDash cart

## File Paths

- **Playwright scripts**: `[INSTALL_DIR]/`
  - `food-order.js` — main CLI dispatcher
  - `session.js` — login + cookie management (per-platform)
  - `compare.js` — cross-platform comparison logic
  - `platforms/ubereats.js` — Uber Eats adapter
  - `platforms/doordash.js` — DoorDash adapter
- **Data**: `~/.food-order/`
  - `ubereats_cookies.json` / `doordash_cookies.json` — session cookies
  - `last-order.json` — last order for reference
  - `output/` — screenshots and debug logs

## Step 1: Parse Input

Determine from the user's message:
- **Action**: discover | compare | order | cart
- **Cuisine/Item**: what they're looking for
- **Restaurant**: specific restaurant (if mentioned)
- **Platform**: ubereats, doordash, or both (default: both for discover/compare)
- **Budget**: $, $$, $$$ (if mentioned, otherwise ask)

## Step 2: Delivery Address (MUST be first interactive step)

**Always ask before searching.** Run:
```bash
cd [INSTALL_DIR] && node food-order.js --platform ubereats --mode addresses
```

If login needed (cookies expired), run:
```bash
cd [INSTALL_DIR] && node session.js ubereats
```
Tell user: "Please log in to Uber Eats in the browser." Then retry.

**Present addresses:**
```
Where should I deliver to?
1. Home — [YOUR_DEFAULT_ADDRESS], San Francisco
2. Office — 123 Mission St, SF
3. Enter a new address
```

For new address, run:
```bash
cd [INSTALL_DIR] && node food-order.js --platform ubereats --mode set-address --new-address "[YOUR_DEFAULT_ADDRESS], San Francisco, CA"
```

**Store the selected address for the session.** Pass `--address "label"` or `--new-address "text"` to all subsequent commands.

## Step 3: Restaurant Discovery

When user asks for a cuisine type (e.g., "greek food", "thai", "burgers"):

```bash
# Search Uber Eats
cd [INSTALL_DIR] && node food-order.js --platform ubereats --mode discover --cuisine "greek" --budget "$$" --sort rating --address "Home"

# Search DoorDash
cd [INSTALL_DIR] && node food-order.js --platform doordash --mode discover --cuisine "greek" --budget "$$" --sort rating --address "Home"
```

**Parse JSON output.** Present as a combined table:

```
🍽 Greek Restaurants Near You

## Uber Eats
| # | Restaurant | Rating | Price | Delivery | Fee |
|---|-----------|--------|-------|----------|-----|
| 1 | Nick the Greek | 4.7 (2.1k) | $$ | 25 min | $0.99 |
| 2 | Souvla | 4.8 (3.4k) | $$$ | 30 min | $2.99 |

## DoorDash
| # | Restaurant | Rating | Price | Delivery | Fee |
|---|-----------|--------|-------|----------|-----|
| 1 | Nick the Greek | 4.6 (1.8k) | $$ | 20 min | $0.00 |
| 2 | Mediterranean Express | 4.5 (950) | $ | 15 min | $1.99 |
```

Ask: "Want to see a menu, compare prices, or open one in the browser?"

## Step 4: Price Comparison

When user says "compare" or asks about prices:

```bash
cd [INSTALL_DIR] && node food-order.js --mode compare --query "chicken gyro" --restaurant "Nick the Greek" --address "Home"
```

**Present results:**

```
## Chicken Gyro — Price Comparison

### Nick the Greek (same restaurant, both platforms)
| Platform | Item Price | Delivery Fee | Est. Total |
|----------|-----------|-------------|-----------|
| Uber Eats | $12.99 | $0.99 | $13.98 |
| DoorDash | $13.49 | $0.00 | $13.49 |
→ Save $0.49 on DoorDash (free delivery)

### Cheaper Alternatives (4.5+ rating)
| # | Restaurant | Price | Platform | Rating | Est. Total |
|---|-----------|-------|----------|--------|-----------|
| 1 | Gyro King | $10.99 | DoorDash | 4.6 | $12.98 |
| 2 | Med Express | $11.49 | Uber Eats | 4.5 | $12.48 |
```

Ask: "Want to order from any of these?"

## Step 5: Add to Cart

When user confirms an item:

```bash
cd [INSTALL_DIR] && node food-order.js --platform ubereats --mode add --restaurant-name "Nick the Greek" --item-name "Chicken Gyro" --qty 1 --address "Home"
```

**CRITICAL: Parse the `verification` field from JSON output.**
- Check `postCartItems` > `preCartItems`
- Verify the item name appears in `postCart`
- If mismatch, tell the user honestly

Present cart after adding:
```
Added to Uber Eats cart:
- Chicken Gyro x1 — $12.99
Cart total: $12.99 + $0.99 delivery

Open Uber Eats to complete checkout? (I won't checkout for you)
```

## Step 6: View Cart

```bash
cd [INSTALL_DIR] && node food-order.js --platform ubereats --mode cart
```

## Step 7: Open in Browser

To let user browse and order manually:
```bash
cd [INSTALL_DIR] && node food-order.js --platform ubereats --mode open --restaurant-name "Nick the Greek" --headed
```

## Important Rules

- **NEVER auto-checkout.** Only add to cart. User completes payment themselves.
- **NEVER claim items are in cart without verification.** Always check the `verification` field or screenshot.
- **Default address is [YOUR_DEFAULT_ADDRESS], SF.** Confirm once per session, don't re-ask.
- **Ask for budget** if not specified — don't assume.
- **For compare mode**, always show BOTH same-restaurant comparison AND alternatives.
- **If login fails**, tell user to log in manually in the headed browser, then retry.
- **Screenshots** are saved to `~/.food-order/output/` for debugging.
- **If a mode returns 0 results**, check the screenshot to understand what the page showed.
- **Only recommend restaurants with 1,000+ reviews.** Filter out anything under 1k reviews when presenting options. Low review counts mean unreliable ratings. If a restaurant has <1k reviews, only mention it if nothing else is available and flag the low review count.
- **Always include promos/deals** in the comparison. BOGO, % off, free delivery — these change the real cost.
- **Show item-level ratings** when available (e.g., "90% (176 reviews)") — these are more useful than store ratings for specific dishes.
- **Blended scoring** for "best" queries: 50% store rating, 40% affordability (lower price = higher score), 10% review volume bonus (1k+ reviews). Present the score breakdown so the user understands the ranking.

## Scraping Strategy (CRITICAL — read before writing any scraper)

**The food-order.js dispatcher often fails** because platform UI changes frequently. When it fails:

1. **Don't debug the dispatcher.** Write an inline Playwright script in `~/.claude/tools/playwright/` instead.
2. **Uber Eats**: headless Playwright + cookies works. Load cookies from `~/.food-order/ubereats_cookies.json`.
3. **DoorDash**: MUST use CDP (see section below). Headless = Cloudflare block.
4. **Run both platforms in parallel** (two separate Bash calls) for speed.

**Menu/price extraction pattern that works on BOTH platforms:**
```javascript
// Scan body.innerText line-by-line for price patterns
const body = document.body.innerText;
const lines = body.split('\n').filter(l => l.trim());
for (let i = 0; i < lines.length; i++) {
  if (/^\$\d+\.\d{2}$/.test(lines[i].trim())) {
    const itemName = lines[i-1]?.trim(); // item name is 1 line ABOVE the price
    const ratingLine = lines[i+1]?.trim(); // rating is 1 line BELOW
  }
}
```
This is more reliable than card-based CSS selectors which break frequently.

**Restaurant extraction from DoorDash search:**
```javascript
// Store links contain numeric IDs: /store/{storeId}?cursor=...
// Some <a> tags have text, others don't — filter for innerText.length > 10
document.querySelectorAll('a[href*="/store/"]').forEach(a => {
  const storeId = a.getAttribute('href')?.match(/\/store\/(\d+)/)?.[1];
  const text = a.innerText?.trim();
  if (storeId && text?.length > 10) { /* extract name, rating, reviews, time */ }
});
```

**Restaurant extraction from Uber Eats search:**
```javascript
// Store links use slugs: /store/{slug-name}
document.querySelectorAll('a[href*="/store/"]').forEach(a => {
  const slug = a.getAttribute('href')?.match(/\/store\/([^/?]+)/)?.[1];
  // Text extraction works at <a> level on UE
});
```

## DoorDash CDP Mode (CRITICAL)

DoorDash has heavy Cloudflare bot detection. **Headless Playwright WILL get blocked.** Always use CDP mode (connecting to user's real Chrome) for DoorDash.

**How it works:**
1. Chrome must be running with remote debugging: `lsof -i :9223` to check
2. Connect via `chromium.connectOverCDP('http://localhost:9223')`
3. Open a new page in the existing browser context (inherits cookies + Cloudflare clearance)
4. Never close the browser — it's the user's Chrome

**If the food-order.js dispatcher fails for DoorDash**, write an inline CDP script:
```javascript
const { chromium } = require('playwright');
const browser = await chromium.connectOverCDP('http://localhost:9223');
const ctx = browser.contexts()[0];
const page = await ctx.newPage();
// ... do work ...
await page.close(); // close page, NOT browser
```

**DoorDash DOM scraping learnings:**
- Store links use `/store/{storeId}?cursor=...` — extract numeric store ID from href
- Direct navigation to `https://www.doordash.com/store/{storeId}` works and redirects to full slug URL
- Store card text is often empty at the `<a>` level — some `<a>` tags have text, others don't. Filter for links with `innerText.length > 10`
- Menu items: scan `body.innerText` line-by-line looking for `$XX.XX` price patterns, then look backwards 1 line for the item name. More reliable than card-based selectors.
- Ratings appear as `XX% (N)` format (e.g., "87% (65)") — same as Uber Eats thumbs up/down system
- DoorDash search shows a **"Popular Dishes"** section with specific items + prices + ratings across multiple restaurants — very useful for dish-specific searches (e.g., "mapo tofu", "chicken biryani")

**Performance: Smart waits, not static waits.**
The DoorDash adapter uses `waitForContent()` (polls for content every 200ms, returns immediately when ready) instead of static `waitForTimeout()`. A full search → menu → add-to-cart flow takes ~8-10 seconds, not 40+. Benchmark: single store page loads in ~2.3 seconds via CDP.

**Add to cart on DoorDash:**
1. Navigate to store page via `/store/{storeId}`
2. Click item text via `page.evaluate` (find element containing item name, `.click()`)
3. Wait for modal — look for "Add to Cart" or "Add to Order" button
4. Click the add button
5. Verify: check for "Go to Cart" badge or cart item count in page text
