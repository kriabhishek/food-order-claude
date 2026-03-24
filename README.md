# food-order-claude

AI-powered food ordering across Uber Eats and DoorDash. Built for [Claude Code](https://claude.com/claude-code) + Playwright.

Search restaurants, compare prices across platforms, find the best deals, and add to cart. Never auto-checkouts -- you complete payment yourself.

## What it does

- **Discover** restaurants by cuisine, budget, and rating
- **Compare** prices for the same item across Uber Eats and DoorDash
- **Score** restaurants with a blended rating (quality + affordability + review volume)
- **Add to cart** with verification on either platform
- **Find deals** -- surfaces BOGO, % off, and free delivery promos

## Quick start

```bash
git clone https://github.com/kriabhishek/food-order-claude.git
cd food-order-claude
npm install

# Log in to both platforms (opens browser, you sign in manually)
npm run login:ubereats
npm run login:doordash
```

## Usage with Claude Code

Install as a Claude Code skill:

```bash
# Copy to your skills directory
cp SKILL.md ~/.claude/skills/food-order/SKILL.md

# Copy tools
mkdir -p ~/.claude/tools/playwright/food-order/platforms
cp *.js ~/.claude/tools/playwright/food-order/
cp platforms/*.js ~/.claude/tools/playwright/food-order/platforms/
```

Then just tell Claude:
- "Find me the best chicken biryani under $30"
- "Compare prices for a chicken gyro at Nick the Greek"
- "Order mapo tofu from the highest rated place nearby"
- `/food "thai food" $$`

## Usage as standalone CLI

```bash
# Discover Greek restaurants
node food-order.js --platform ubereats --mode discover --cuisine "greek" --sort rating

# Get a restaurant's menu
node food-order.js --platform doordash --mode menu --restaurant-name "Nick the Greek"

# Cross-platform price comparison
node food-order.js --mode compare --query "chicken gyro" --restaurant "Nick the Greek"

# Add to cart
node food-order.js --platform ubereats --mode add \
  --restaurant-name "Nick the Greek" \
  --item-name "Chicken Gyro Pita" --qty 1

# View cart
node food-order.js --platform ubereats --mode cart

# Open restaurant in browser (for manual browsing)
node food-order.js --platform doordash --mode open \
  --restaurant-name "Nick the Greek" --headed
```

## CLI flags

| Flag | Description |
|------|-------------|
| `--platform ubereats\|doordash` | Target platform (default: both for compare) |
| `--mode` | `discover`, `menu`, `search-item`, `compare`, `add`, `cart`, `open`, `addresses`, `set-address` |
| `--cuisine "greek"` | Cuisine type for discovery |
| `--budget $\|$$\|$$$` | Price filter |
| `--sort rating\|price` | Sort results |
| `--restaurant-name "Name"` | Target restaurant |
| `--restaurant-id "ID"` | Target by platform ID |
| `--query "item name"` | Search/compare query |
| `--item-name "name"` | Item to add to cart |
| `--qty 1` | Quantity |
| `--address "Home"` | Use saved address by label |
| `--new-address "123 Main St"` | Set new delivery address |
| `--headed` | Show browser window |

## Architecture

```
food-order-claude/
  food-order.js       # Main CLI dispatcher
  session.js          # Login, cookies, browser management
  compare.js          # Cross-platform comparison logic
  platforms/
    ubereats.js       # Uber Eats adapter (headless Playwright)
    doordash.js       # DoorDash adapter (CDP mode for Cloudflare)
  SKILL.md            # Claude Code skill definition
```

**Platform adapters** export a standard interface: `getAddresses`, `setAddress`, `searchRestaurants`, `getMenu`, `searchItem`, `addToCart`, `getCart`, `openRestaurant`.

**Data extraction** uses `body.innerText` line scanning (not CSS selectors) for reliability across UI changes.

## DoorDash + Cloudflare

DoorDash has aggressive bot detection. Headless browsers get blocked. The DoorDash adapter uses **CDP mode** -- connecting Playwright to your real Chrome browser via the Chrome DevTools Protocol.

This happens automatically when you use the CLI. If you're integrating manually:

```bash
# Option 1: Let the script launch Chrome (automatic)
node food-order.js --platform doordash --mode discover --cuisine "indian"

# Option 2: Launch Chrome yourself with remote debugging
google-chrome --remote-debugging-port=9223 --user-data-dir=/tmp/chrome-dd

# Option 3: Connect to already-running Chrome
export CDP_PORT=9223  # if Chrome is on a different port
```

## Configuration

| Env var | Default | Description |
|---------|---------|-------------|
| `FOOD_ORDER_DATA` | `~/.food-order/` | Data directory (cookies, screenshots) |
| `CHROME_PATH` | auto-detect | Path to Chrome/Chromium binary |
| `CDP_PORT` | `9223` | Chrome DevTools Protocol port for DoorDash |

## How scoring works

When you ask "find the best X", restaurants are ranked by a blended score:

- **50%** store rating (normalized to 0-1)
- **40%** affordability (lower price = higher score)
- **10%** review volume bonus (1,000+ reviews = bonus)

Only restaurants with 1,000+ reviews are recommended by default. Item-level ratings (e.g., "90% approval on 176 ratings") are shown when available and are more reliable than store ratings for specific dishes.

## Limitations

- No auto-checkout (by design -- you always complete payment)
- Requires active login session on both platforms
- Cart operations need you to be logged in
- DoorDash requires real Chrome (not headless) due to Cloudflare
- Search results depend on your delivery address and platform availability
- Platform UI changes may require scraper updates

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "Login timeout" | Open browser manually, log in, the script auto-detects |
| DoorDash blocked by Cloudflare | Ensure Chrome is running, check CDP port |
| Empty search results | Check `output/` screenshots to see what the page actually loaded |
| Cart verification failed | Item may be unavailable, check the menu first |
| Chrome not found | Set `CHROME_PATH` env var to your Chrome binary path |

## License

MIT
