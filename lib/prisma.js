// Makes a Prisma Client. Prisma 7 talks to PostgreSQL through a driver
// adapter, here the one for node-postgres.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";

export function createPrisma(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) throw new Error("DATABASE_URL is not set. Copy .env.sample to .env and fill it in.");
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
