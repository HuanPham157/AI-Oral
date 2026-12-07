export type ReadingDifference = {
  type: 'deletion' | 'insertion' | 'substitution';
  position: number;
  reference_token: string | null;
  recognized_token: string | null;
};

export type ReadingAnalysis = {
  kind: 'reading';
  recognized_text: string;
  criteria: {
    name: string;
    awarded_points: number;
    max_points: number;
  }[];
  errors: ReadingDifference[];
};