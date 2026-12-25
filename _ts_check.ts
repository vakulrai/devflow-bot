import { tools } from "./src/agent/tools.js";
import { createOrderDb } from "./src/agent/orders.js";
const t = tools.find((x) => x.definition.name === "track_shipment")!;
const ctx = { orders: createOrderDb(), searchDocs: async () => [], today: new Date("2026-12-25T10:00:00Z") };
for (const [id, email] of [["NW-1003","alice@example.com"],["NW-1001","alice@example.com"],["NW-1003","bob@example.com"]])
  console.log(id, email, "→", JSON.stringify(await t.run({ order_id: id, email }, ctx)));
