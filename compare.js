/**
 * Cross-platform price comparison
 * Searches for a specific item on both Uber Eats and DoorDash,
 * compares prices at the same restaurant, and finds cheaper alternatives.
 */

const { login, cleanup, log, PLATFORMS } = require('./session');

async function run(opts) {
  const { query, restaurantName } = opts;
  if (!query) return { success: false, error: 'Missing --query' };

  log(`Comparing "${query}" across platforms${restaurantName ? ` at ${restaurantName}` : ''}`);

  const results = { success: true, query, sameRestaurant: null, alternatives: [] };

  // Search both platforms in sequence (parallel would need 2 browser instances)
  for (const platform of ['ubereats', 'doordash']) {
    try {
      const adapter = require(`./platforms/${platform}.js`);
      const session = await login(platform, { headed: false });
      if (!session.page) session.page = await session.context.newPage();

      const config = PLATFORMS[platform];
      await session.page.goto(config.feedUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await session.page.waitForTimeout(5000);

      // Dismiss overlays
      try { await session.page.locator('button:has-text("Accept"), button:has-text("Got it"), button[aria-label="Close"]').first().click({ timeout: 1500 }); } catch {}

      // Set address if provided
      if (opts.address || opts.newAddress) {
        await adapter.setAddress(session.page, { label: opts.address, newAddress: opts.newAddress });
      }

      // If restaurant specified, get its menu and find the item
      if (restaurantName) {
        const menu = await adapter.getMenu(session.page, { restaurantName });
        const match = menu.find(item =>
          item.name.toLowerCase().includes(query.toLowerCase()) ||
          query.toLowerCase().includes(item.name.toLowerCase())
        );

        if (match) {
          if (!results.sameRestaurant) {
            results.sameRestaurant = { restaurant: restaurantName, items: [] };
          }
          results.sameRestaurant.items.push({
            platform,
            name: match.name,
            price: parseFloat(match.price) || 0,
            id: match.id,
          });
        }
      }

      // Search for the item across all restaurants
      const items = await adapter.searchItem(session.page, { query, sort: 'price' });
      items.forEach(item => {
        results.alternatives.push({
          platform,
          name: item.name,
          price: item.price,
          restaurant: item.restaurant,
          restaurantId: item.restaurantId,
          rating: item.rating,
          deliveryFee: item.deliveryFee,
          totalEstimate: (item.price || 0) + (item.deliveryFee || 0),
        });
      });

      await cleanup(session);
    } catch (e) {
      log(`${platform} comparison failed: ${e.message?.substring(0, 50)}`);
    }
  }

  // Sort alternatives by total estimated cost
  results.alternatives.sort((a, b) => (a.totalEstimate || a.price || 0) - (b.totalEstimate || b.price || 0));
  results.alternatives = results.alternatives.slice(0, 10);

  // Calculate savings if same restaurant found on both platforms
  if (results.sameRestaurant?.items?.length === 2) {
    const [a, b] = results.sameRestaurant.items;
    const diff = Math.abs(a.price - b.price);
    const cheaper = a.price < b.price ? a.platform : b.platform;
    results.sameRestaurant.savings = { amount: diff.toFixed(2), cheaperOn: cheaper };
  }

  return results;
}

module.exports = { run };
