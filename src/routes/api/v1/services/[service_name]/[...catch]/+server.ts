import { createGateway } from '#lib/server/index.js'; //IMPORTANT Use: @sourceregistry/sveltekit-service-manager in production.

/**
 * Only the services listed in `access` are reachable through this gateway.
 * `fallback` routes every HTTP method (including OPTIONS) to the gateway.
 */
export const { fallback } = createGateway({
    accessKey: 'api:v1',
    access: ['ping']
}).endpoint;
