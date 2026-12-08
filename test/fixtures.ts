// TEST-ONLY hand-written listings. Never imported by src/ and never served.
import type { Listing } from "../src/data/rentcast.ts";

export const LISTINGS: Listing[] = [
  { id: "a", formattedAddress: "1 Test St, Denver, CO 80202", addressLine1: "1 Test St", city: "Denver", state: "CO", latitude: 39.75, longitude: -104.99, bedrooms: 3, bathrooms: 2, price: 700000, squareFootage: 1800, yearBuilt: 1995, propertyType: "Single Family", hoa: { fee: 0 }, daysOnMarket: 10 },
  { id: "b", formattedAddress: "2 Test St, Denver, CO 80202", addressLine1: "2 Test St", city: "Denver", state: "CO", latitude: 39.76, longitude: -104.98, bedrooms: 4, bathrooms: 3, price: 768000, squareFootage: 2400, yearBuilt: 2005, propertyType: "Single Family", daysOnMarket: 3 },
  { id: "c", formattedAddress: "3 Test St, Denver, CO 80202", addressLine1: "3 Test St", city: "Denver", state: "CO", latitude: 39.74, longitude: -104.97, bedrooms: 2, bathrooms: 1, price: 450000, squareFootage: 900, yearBuilt: 1960, propertyType: "Condo", hoa: { fee: 350 }, daysOnMarket: 40 },
  { id: "d", formattedAddress: "4 Test St, Denver, CO 80202", addressLine1: "4 Test St", city: "Denver", state: "CO", latitude: 39.73, longitude: -104.96, bedrooms: 3, bathrooms: 2.5, price: 640000, yearBuilt: 1985, propertyType: "Townhouse", daysOnMarket: 60 },
];
