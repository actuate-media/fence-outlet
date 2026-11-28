import { handleMcpAuthorize } from '@prenta/core/api';
import { ensureCmsDb } from '../../../lib/cms-db';

export function GET(request: Request) {
  ensureCmsDb();
  return handleMcpAuthorize(request);
}
