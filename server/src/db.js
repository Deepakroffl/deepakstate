import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from './config.js';

export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: config.databaseUrl, max: config.dbPoolMax, options: '-c timezone=UTC' }),
  transactionOptions: { maxWait: 20000, timeout: 20000 },
});
