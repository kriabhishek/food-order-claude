# CLAUDE.md

## Project overview

Food ordering automation for US delivery platforms (Uber Eats, DoorDash) via Playwright browser automation. Designed to work as a Claude Code skill or standalone CLI.

## Architecture

- `food-order.js` — main CLI dispatcher, routes `--mode` flags to platform adapters
- `session.js` — browser lifecycle, cookie persistence, CDP management, cross-platform Chrome detection
- `compare.js` — runs both platform adapters in parallel and merges results
- `platforms/ubereats.js` — Uber Eats adapter (headless Playwright + cookies)
- `platforms/doordash.js` — DoorDash adapter (CDP mode for Cloudflare bypass)
- `SKILL.md` — Claude Code skill definition (copy to `~/.claude/skills/food-order/`)

## Key patterns

### Data extraction
All adapters use `body.innerText` line scanning rather than CSS selectors. This is more resilient to UI changes:
```javascript
const lines = body.split('\n').filter(l => l.trim());
for (let i = 0; i < lines.length; i++) {
  if (/^\$\d+\.\d{2}$/.test(lines[i].trim())) {
    const itemName = lines[i-1]?.trim(); // name is 1 line above price
  }
}
```

### DoorDash requires CDP
DoorDash has aggressive Cloudflare bot detection. Headless Playwright gets blocked. Always use CDP mode (connecting to real Chrome via DevTools Protocol). The adapter handles this automatically.

### Smart waits
DoorDash adapter uses `waitForContent()` (polls every 200ms, returns when content appears) instead of static `waitForTimeout()`. Benchmarked at ~2.3s per page vs ~6-8s with static waits.

## Testing changes

```bash
# Test Uber Eats search
node food-order.js --platform ubereats --mode discover --cuisine "thai" --headed

# Test DoorDash with CDP
node food-order.js --platform doordash --mode menu --restaurant-id "24292001" --headed

# Test comparison
node food-order.js --mode compare --query "pad thai"
```

## Adding a new platform

1. Create `platforms/{name}.js`
2. Export: `getAddresses`, `setAddress`, `searchRestaurants`, `getMenu`, `searchItem`, `addToCart`, `getCart`, `openRestaurant`
3. Add platform config to `PLATFORMS` in `session.js`
4. Add routing in `food-order.js`

## Environment variables

- `FOOD_ORDER_DATA` — data directory (default: `~/.food-order/`)
- `CHROME_PATH` — Chrome binary path (auto-detected on macOS/Linux/Windows)
- `CDP_PORT` — Chrome DevTools Protocol port (default: 9223)
