import type { AgentRegistry } from '../../adapters/registry.js';
import type { AgentAdapter } from '../../adapters/base-adapter.js';

export interface RoutingRequest { target: string }
export interface Router { select(request: RoutingRequest): AgentAdapter }

export class ExplicitRouter implements Router {
  constructor(private readonly registry: AgentRegistry) {}

  select({ target }: RoutingRequest): AgentAdapter {
    return this.registry.get(target);
  }
}
