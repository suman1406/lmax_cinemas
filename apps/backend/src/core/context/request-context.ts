import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context carried via AsyncLocalStorage. Populated by
 * CorrelationMiddleware (correlationId) and by tenant resolution
 * (host-based for public routes now; token claims in later phases).
 */
export interface RequestContext {
  correlationId: string;
  tenantId?: string;
  locationIds?: string[];
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function currentContext(): RequestContext | undefined {
  return requestContext.getStore();
}
