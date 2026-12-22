// Recovery for a locked-out owner: run where DATABASE_URL points at the live database.
import { prisma } from '../src/db.js';
import { config } from '../src/config.js';
import { createToken } from '../src/lib/tokens.js';

const email = process.argv[2]?.trim().toLowerCase();
const user = email && await prisma.user.findUnique({ where: { email } });
if (!user) {
  console.error(email ? 'No account with that email.' : 'Usage: npm run reset-link -- you@example.com');
  process.exitCode = 1;
} else {
  console.log(`Open within 1 hour:\n${config.appUrl}/reset#token=${await createToken(user.id, 'RESET_PASSWORD', 3600_000)}`);
}
await prisma.$disconnect();
