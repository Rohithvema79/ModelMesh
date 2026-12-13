import { Identifier } from '../protocols/task.js';
import type { AgentAdapter } from './base-adapter.js';

export class AgentRegistry {
  private readonly adapters = new Map<string, AgentAdapter>();

  constructor(adapters: readonly AgentAdapter[]) {
    for (const adapter of adapters) {
      const id = Identifier.parse(adapter.id);
      if (this.adapters.has(id)) throw new Error('Duplicate adapter registration.');
      this.adapters.set(id, adapter);
    }
  }

  get(id: string): AgentAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new Error('Unknown agent. Run modelmesh agents to list supported targets.');
    return adapter;
  }

  list(): AgentAdapter[] {
    return [...this.adapters.values()];
  }
}
