import { getPrentaConfig, initDB, isDBInitialized, setPrentaConfig } from '@prenta/core';
import config from '../prenta.config';
import { getPrisma } from './prisma';

/**
 * Hand the Prisma client and the project config to Prenta if no route has done
 * so yet in this function instance. Call it at the top of any route that uses
 * a `@prenta/core` helper outside the `/api/cms` handler.
 *
 * The config matters as much as the client: the OAuth consent redirect is built
 * from `admin.path`, and without the config an isolated function falls back
 * to `/admin`. A config the CMS handler already registered is left alone.
 */
export function ensureCmsDb(): void {
  if (!isDBInitialized()) initDB(getPrisma());
  if (!getPrentaConfig()) setPrentaConfig(config);
}
