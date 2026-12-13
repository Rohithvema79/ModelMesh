import path from 'node:path';
import { z } from 'zod';
import { StateStore } from '../storage/state-store.js';
import { checkOrchestratorContext } from '../security/permission-manager.js';
import { readJson } from '../utils/files.js';
import { QuotaSnapshot } from '../protocols/agent-state.js';
import { Attribution, ExecutionKind } from '../protocols/performance.js';
import { Identifier } from '../protocols/task.js';
import { quotaDeltas } from '../core/performance/quota-delta.js';
import { capabilityProfiles, predictionAccuracy } from '../core/performance/predictor.js';
import { flags, strings, required } from './args.js';

export async function performanceCommand(args: string[]) {
  const [command, ...rest] = args;
  const root = process.env.MODELMESH_HOME || path.join(process.cwd(), '.modelmesh');
  if (command === 'attach-quota') {
    await checkOrchestratorContext(process.cwd());
    const values = flags(rest, {
      ...strings('task', 'attempt', 'before', 'after', 'provider', 'attribution', 'resolution'),
      settled: { type: 'boolean' }, 'confirm-exclusive': { type: 'boolean' },
    });
    const task = Identifier.parse(required(values.task, 'task'));
    const provider = Identifier.parse(required(values.provider, 'provider'));
    const attempt = z.number().int().min(1).max(100).parse(Number(required(values.attempt, 'attempt')));
    const attribution = Attribution.parse(values.attribution ?? 'unknown');
    if (attribution === 'operator_confirmed_exclusive' && values['confirm-exclusive'] !== true) {
      throw new Error('Exclusive attribution requires --confirm-exclusive after checking for other activity on this account.');
    }
    const snapshot = async (filename: string) => {
      const raw = await readJson(filename, 512_000);
      const entries = Array.isArray(raw) ? z.array(QuotaSnapshot).max(100).parse(raw) : [QuotaSnapshot.parse(raw)];
      const matches = entries.filter((entry) => entry.provider === provider && entry.provenance === 'provider');
      if (matches.length !== 1) throw new Error('Supply one official provider observation for the selected account in each file.');
      return matches[0]!;
    };
    const [before, after] = await Promise.all([snapshot(required(values.before, 'before')), snapshot(required(values.after, 'after'))]);
    const resolutionPercent = z.number().positive().max(100).parse(Number(values.resolution ?? 1));
    const store = new StateStore(root);
    try {
      const updated = store.annotateQuota(task, attempt, { before, after, attribution, resolutionPercent, settled: values.settled === true });
      if (!updated) throw new Error('Attempt was not found.');
      return { task, attempt, attribution, deltas: quotaDeltas(updated) };
    } finally {
      store.close();
    }
  }

  const values = flags(rest, strings('kind', 'provider', 'model', 'limit', 'minimum-samples'));
  const kind = values.kind === undefined ? undefined : ExecutionKind.parse(values.kind);
  const limit = z.number().int().min(1).max(20_000).parse(Number(values.limit ?? 2000));
  const minimum = z.number().int().min(3).max(40).parse(Number(values['minimum-samples'] ?? 5));
  const store = new StateStore(root, true);
  try {
    const rows = store.performanceHistory(limit, kind)
      .filter((row) => (!values.provider || row.provider === values.provider) && (!values.model || row.model === values.model));
    switch (command) {
      case 'history': return { count: rows.length, observations: rows.map((row) => ({ ...row, quotaDeltas: quotaDeltas(row) })) };
      case 'profiles': return { minimum, profiles: capabilityProfiles(rows, minimum) };
      case 'accuracy': {
        const groups = predictionAccuracy(rows);
        return { status: groups.length ? 'available' : 'unavailable', comparisons: groups };
      }
      case 'overhead': {
        const sum = (values: Array<number | null>) => ({ recorded: values.filter((value) => value !== null).length,
          milliseconds: values.some((value) => value !== null) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null });
        return ExecutionKind.options.flatMap((kind) => {
          const byKind = rows.filter((row) => row.kind === kind);
          if (!byKind.length) return [];
          return [{ kind, attempts: byKind.length, planning: sum(byKind.map((row) => row.planningMs)),
            manualHandoverWait: sum(byKind.map((row) => row.handoverMs)),
            measuredHandoverOverhead: sum(byKind.map((row) => row.handoverOverheadMs ?? null)),
            integration: sum(byKind.map((row) => row.integrationMs)),
            validation: sum(byKind.map((row) => row.validationMs)) }];
        });
      }
      default: throw new Error('Unknown performance command. Run modelmesh --help.');
    }
  } finally {
    store.close();
  }
}
