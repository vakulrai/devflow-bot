// Mock order database for the fictional "Northwind Gadgets" store.
// In client work this is their Shopify / WooCommerce / Drupal Commerce / ERP API.
// The agent never touches this directly: only through the tools in tools.ts.

export type Category = "headphones" | "laptop" | "phone" | "accessory" | "gift_card" | "wearable";

export type OrderItem = {
  sku: string;
  name: string;
  category: Category;
  price: number;
  opened: boolean;
  finalSale?: boolean;
};

export type ReturnRecord = {
  returnId: string;
  sku: string;
  reason: string;
  createdAt: string;
};

export type Order = {
  id: string;
  email: string;
  status: "processing" | "shipped" | "delivered";
  deliveredAt?: string; // YYYY-MM-DD
  items: OrderItem[];
  returns: ReturnRecord[];
};

// Dates are relative to today, so the examples keep working whenever you run them.
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

// A fresh copy each time, so tests and server restarts always start from the same data.
export function createOrderDb(): Map<string, Order> {
  const orders: Order[] = [
    {
      id: "NW-1001",
      email: "alice@example.com",
      status: "delivered",
      deliveredAt: daysAgo(10),
      items: [
        { sku: "HP-200", name: "Wireless Headphones", category: "headphones", price: 129, opened: true },
        { sku: "CB-USB", name: "USB-C Cable 2m", category: "accessory", price: 15, opened: false },
      ],
      returns: [],
    },
    {
      id: "NW-1002",
      email: "bob@example.com",
      status: "delivered",
      deliveredAt: daysAgo(45),
      items: [{ sku: "LT-14", name: "14-inch Laptop", category: "laptop", price: 899, opened: true }],
      returns: [],
    },
    {
      id: "NW-1003",
      email: "alice@example.com",
      status: "shipped",
      items: [{ sku: "PC-CASE", name: "Phone Case", category: "accessory", price: 25, opened: false }],
      returns: [],
    },
    {
      id: "NW-1004",
      email: "carol@example.com",
      status: "delivered",
      deliveredAt: daysAgo(5),
      items: [
        { sku: "GC-50", name: "Gift Card $50", category: "gift_card", price: 50, opened: false },
        { sku: "SW-1", name: "Smartwatch", category: "wearable", price: 199, opened: false, finalSale: true },
      ],
      returns: [],
    },
  ];
  return new Map(orders.map((o) => [o.id, o]));
}

export function daysSince(date: string, today = new Date()): number {
  return Math.floor((today.getTime() - new Date(date).getTime()) / 86_400_000);
}
