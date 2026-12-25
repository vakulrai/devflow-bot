// Pretends to be the online store and sends events to your server's webhook.
//
//   npm run simulate -- purchase    one purchase                     → notifies
//   npm run simulate -- interest    3 views of the same product      → notifies on the 3rd
//   npm run simulate -- cart        add to cart                      → notifies
//   npm run simulate -- browse      a single view                    → ignored by the gate
//   npm run simulate -- duplicate   the same purchase sent twice     → second one ignored
//
// Customer and product ids are real DummyJSON records (users 1-208, products 1-194).
// Add a customer id and product id to choose your own:  npm run simulate -- purchase 12 78

import "dotenv/config";

const scenario = process.argv[2] ?? "purchase";
const customerId = Number(process.argv[3] ?? 5);
const productId = Number(process.argv[4] ?? 121);
const port = process.env.PORT ?? 3000;
const url = `http://localhost:${port}/store/events`;
const stamp = Date.now();

type Event = { id: string; type: string; customerId: number; productId: number; quantity?: number };

const scenarios: Record<string, Event[]> = {
  purchase: [{ id: `ord-${stamp}`, type: "purchase", customerId, productId, quantity: 2 }],
  interest: [1, 2, 3].map((i) => ({ id: `view-${stamp}-${i}`, type: "product_view", customerId, productId })),
  cart: [{ id: `cart-${stamp}`, type: "add_to_cart", customerId, productId, quantity: 1 }],
  browse: [{ id: `view-${stamp}`, type: "product_view", customerId, productId: productId + 1 }],
  duplicate: [
    { id: `ord-dup-${stamp}`, type: "purchase", customerId, productId, quantity: 1 },
    { id: `ord-dup-${stamp}`, type: "purchase", customerId, productId, quantity: 1 },
  ],
};

async function main() {
  const events = scenarios[scenario];
  if (!events) {
    console.error(`Unknown scenario "${scenario}". Use: ${Object.keys(scenarios).join(", ")}`);
    process.exit(1);
  }

  for (const event of events) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.STORE_WEBHOOK_SECRET ? { "x-store-secret": process.env.STORE_WEBHOOK_SECRET } : {}),
      },
      body: JSON.stringify(event),
    });
    console.log(`sent ${event.type} (${event.id}) → HTTP ${res.status} ${await res.text()}`);
    await new Promise((r) => setTimeout(r, 300));
  }

  console.log(`\nDone. Watch the server terminal, your Google Chat space, or GET http://localhost:${port}/store/activity`);
}

main().catch((err) => {
  console.error(`Could not reach ${url}. Is "npm run dev" running?\n`, err.message);
  process.exit(1);
});
