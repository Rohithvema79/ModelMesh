import { z } from 'zod';

export const WorkCategory = z.enum([
  'frontend', 'backend', 'architecture', 'database', 'api-integration', 'testing', 'debugging',
  'refactoring', 'documentation', 'large-context', 'implementation', 'analysis', 'review',
]);
export type WorkCategory = z.infer<typeof WorkCategory>;
export const Complexity = z.enum(['low', 'medium', 'high']);
export const WorkEstimate = z.strictObject({
  category: WorkCategory.optional(),
  complexity: Complexity.optional(),
  projectTasks: z.number().int().nonnegative().optional(),
  contextTokens: z.number().int().nonnegative().optional(),
});
