import { handleMcpToken } from '@prenta/core/api';
import { ensureCmsDb } from '../../../lib/cms-db';

export function POST(request: Request) {
  ensureCmsDb();
  return handleMcpToken(request);
}
