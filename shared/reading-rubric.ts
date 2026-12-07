export const accuracyLabel = 'Độ chính xác nội dung';
export const completionLabel = 'Hoàn thành bài đọc';

export function readingRubric(maxScore: number) {
  const cents = Math.round(maxScore * 100);
  const accuracy = Math.round(cents * 0.7);
  return [
    { criterion_text: accuracyLabel, position: 1, max_points: accuracy / 100 },
    { criterion_text: completionLabel, position: 2, max_points: (cents - accuracy) / 100 },
  ];
}

export function looksLikeReading(question: string, reference?: string | null) {
  const normalized = (value: string) => value.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
  return !!reference?.trim() && (normalized(question) === normalized(reference) ||
    /^\s*(?:em |bạn )?(?:hãy )?đọc thành tiếng(?=\s|[.:,!?]|$)/iu.test(question.normalize('NFC')));
}
