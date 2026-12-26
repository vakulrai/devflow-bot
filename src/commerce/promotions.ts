// Mock promotions. In client work: their Shopify discounts, a CRM or a coupon service.

export type Promotion = {
  code: string;
  description: string;
  percentOff: number;
  category: string | null; // null = works on every category
  expiresAt: string;       // YYYY-MM-DD
};

const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export const promotions: Promotion[] = [
  { code: "PHONE10", description: "10% off smartphones", percentOff: 10, category: "smartphones", expiresAt: daysFromNow(7) },
  { code: "LAPTOP10", description: "10% off laptops", percentOff: 10, category: "laptops", expiresAt: daysFromNow(3) },
  { code: "BEAUTY15", description: "15% off beauty products", percentOff: 15, category: "beauty", expiresAt: daysFromNow(14) },
  { code: "WELCOMEBACK", description: "5% off anything for returning customers", percentOff: 5, category: null, expiresAt: daysFromNow(30) },
  { code: "SUMMER20", description: "20% off everything", percentOff: 20, category: null, expiresAt: daysFromNow(-10) }, // EXPIRED: must never be offered
];