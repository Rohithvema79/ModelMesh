export const initialScenario = {
  codexFive: 27,
  claudeFive: 78,
  codexWeek: 64,
  claudeWeek: 72,
  codexHours: 4,
  claudeHours: 2,
  codexDays: 5,
  claudeDays: 3,
  context: 48,
  complexity: 'medium' as 'low' | 'medium' | 'high',
};

export type Scenario = typeof initialScenario;
