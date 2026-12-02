// A made-up product catalogue, kept in memory so this domain runs with no
// database. Swap it for a real API or database call in a real domain.
export interface Product {
  sku: string;
  name: string;
  category: "tents" | "sleeping bags" | "backpacks" | "stoves";
  priceGbp: number;
  stock: number;
  weightKg: number;
  description: string;
}

export const products: Product[] = [
  {
    sku: "TNT-100",
    name: "Ridgeline 1 Tent",
    category: "tents",
    priceGbp: 129,
    stock: 14,
    weightKg: 1.2,
    description: "One-person backpacking tent, 3-season, 2 kg pack size.",
  },
  {
    sku: "TNT-200",
    name: "Ridgeline 2 Tent",
    category: "tents",
    priceGbp: 189,
    stock: 3,
    weightKg: 1.9,
    description: "Two-person version of the Ridgeline, with two doors.",
  },
  {
    sku: "TNT-400",
    name: "Basecamp 4 Tent",
    category: "tents",
    priceGbp: 349,
    stock: 0,
    weightKg: 6.8,
    description: "Four-person family tent with a porch. Back in stock next month.",
  },
  {
    sku: "SLP-010",
    name: "Summit -10 Sleeping Bag",
    category: "sleeping bags",
    priceGbp: 249,
    stock: 6,
    weightKg: 1.4,
    description: "Down bag rated to -10 °C comfort, for winter camping.",
  },
  {
    sku: "SLP-005",
    name: "Valley 5 Sleeping Bag",
    category: "sleeping bags",
    priceGbp: 79,
    stock: 22,
    weightKg: 1.1,
    description: "Synthetic bag rated to 5 °C, for summer trips.",
  },
  {
    sku: "BAG-040",
    name: "Trail 40 Backpack",
    category: "backpacks",
    priceGbp: 99,
    stock: 9,
    weightKg: 1.0,
    description: "40-litre pack with a rain cover, for overnight hikes.",
  },
  {
    sku: "BAG-065",
    name: "Expedition 65 Backpack",
    category: "backpacks",
    priceGbp: 179,
    stock: 2,
    weightKg: 2.1,
    description: "65-litre pack with an adjustable back, for long trips.",
  },
  {
    sku: "STV-001",
    name: "Pocket Gas Stove",
    category: "stoves",
    priceGbp: 35,
    stock: 40,
    weightKg: 0.1,
    description: "Tiny screw-on gas stove. Gas canisters sold separately.",
  },
];
