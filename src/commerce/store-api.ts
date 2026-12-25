// Client for the store's product/customer API. We use DummyJSON (https://dummyjson.com),
// a free public demo API with realistic products, users and carts.
// In client work this file becomes Shopify / WooCommerce / Drupal Commerce: the agents
// don't change, because they only see the functions below.
//
// Two production habits:
//  - Timeouts on every request: a slow API must not hang the whole pipeline.
//  - Return only the fields the agents need. Less data = fewer tokens = lower cost,
//    and no personal data (email, phone, address) is ever sent to the LLM.

const BASE_URL = process.env.STORE_API_URL ?? "https://dummyjson.com";

export type Product = {
  id: number;
  title: string;
  category: string;
  brand: string | null;
  price: number;
  discountPercentage: number;
  rating: number;
  stock: number;
};

export type Customer = { id: number; name: string; city: string | null; country: string | null };

export type Cart = { id: number; total: number; items: { productId: number; title: string; quantity: number }[] };

export type StoreApi = {
  getProduct(id: number): Promise<Product | null>;
  searchProducts(query: string, limit?: number): Promise<Product[]>;
  productsInCategory(category: string, limit?: number): Promise<Product[]>;
  getCustomer(id: number): Promise<Customer | null>;
  getCustomerCarts(id: number): Promise<Cart[]>;
};

async function getJson(path: string): Promise<unknown | null> {
  const res = await fetch(`${BASE_URL}${path}`, { signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Store API ${path} failed: HTTP ${res.status}`);
  return res.json();
}

type RawProduct = Product & Record<string, unknown>;

function toProduct(p: RawProduct): Product {
  return {
    id: p.id,
    title: p.title,
    category: p.category,
    brand: (p.brand as string | undefined) ?? null,
    price: p.price,
    discountPercentage: p.discountPercentage,
    rating: p.rating,
    stock: p.stock,
  };
}

export const dummyJsonStore: StoreApi = {
  async getProduct(id) {
    const data = (await getJson(`/products/${id}`)) as RawProduct | null;
    return data ? toProduct(data) : null;
  },

  async searchProducts(query, limit = 5) {
    const data = (await getJson(`/products/search?q=${encodeURIComponent(query)}&limit=${limit}`)) as {
      products: RawProduct[];
    };
    return data.products.map(toProduct);
  },

  async productsInCategory(category, limit = 5) {
    const data = (await getJson(`/products/category/${encodeURIComponent(category)}?limit=${limit}`)) as {
      products: RawProduct[];
    } | null;
    return data ? data.products.map(toProduct) : [];
  },

  async getCustomer(id) {
    const u = (await getJson(`/users/${id}`)) as {
      id: number; firstName: string; lastName: string; address?: { city?: string; country?: string };
    } | null;
    if (!u) return null;
    // Deliberately dropping email, phone, birth date, address lines, bank details...
    return { id: u.id, name: `${u.firstName} ${u.lastName}`, city: u.address?.city ?? null, country: u.address?.country ?? null };
  },

  async getCustomerCarts(id) {
    const data = (await getJson(`/carts/user/${id}`)) as {
      carts: { id: number; total: number; products: { id: number; title: string; quantity: number }[] }[];
    } | null;
    return (data?.carts ?? []).map((c) => ({
      id: c.id,
      total: c.total,
      items: c.products.map((p) => ({ productId: p.id, title: p.title, quantity: p.quantity })),
    }));
  },
};
