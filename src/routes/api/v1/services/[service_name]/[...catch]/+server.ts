import { ServiceManager } from '#lib/server/index.js'; //IMPORTANT Use: @sourceregistry/sveltekit-service-manager in production.

const { endpoint, access } = ServiceManager.Base();

/**
 * `fallback` routes every HTTP method (including OPTIONS) to the gateway.
 * Look for implementation in the $lib/server/services folder
 */
export const { fallback } = endpoint;

/**
 * This the services calls are restricted to only these services
 */
access('ping');
