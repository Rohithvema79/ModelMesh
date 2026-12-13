export const documents = {
  introduction: ['Introduction', 'What ModelMesh does and how the local alpha works.'],
  'quick-start': ['Quick start', 'Open an installed skill and inspect your first plan.'],
  installation: ['Installation', 'Offline setup for Windows, Linux and macOS.'],
  architecture: ['Architecture', 'Follow the request through the local CLI, engines and Git workspaces.'],
  routing: ['Routing', 'How eligibility, reserves, context and overhead affect agent selection.'],
  'project-coordination': ['Project coordination', 'Dependency graphs, shared contracts, verification and integration.'],
  'supported-providers': ['Supported providers', 'Codex and Claude Code support in the local alpha.'],
  'account-eligibility': ['Account eligibility', 'Check billing, freshness and eligible execution modes.'],
  'plan-only-mode': ['Plan-only mode', 'Inspect routing and dependencies before implementation starts.'],
  'worker-recovery': ['Worker recovery', 'Resume from the last validated checkpoint and restage a failed task.'],
  security: ['Security', 'Local threat model, permissions and release integrity.'],
  troubleshooting: ['Troubleshooting', 'Diagnose installation, eligibility and workspace issues.'],
  uninstallation: ['Uninstallation', 'Remove managed skills and runtime slots while preserving history.'],
  changelog: ['Changelog', 'What shipped in the local alpha.'],
  'known-limitations': ['Known limitations', 'Platform, provider, benchmark and distribution gates.'],
} as const;

export type DocumentSlug = keyof typeof documents;
export const documentSlugs = Object.keys(documents) as DocumentSlug[];

export function isDocumentSlug(slug: string): slug is DocumentSlug {
  return Object.hasOwn(documents, slug);
}
