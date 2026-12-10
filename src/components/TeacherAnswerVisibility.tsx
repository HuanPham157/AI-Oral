'use client';

import { useState } from 'react';
import { backendFetch } from '@/lib/oralcheck-client';
export default function TeacherAnswerVisibility({
  assignmentId,
}: {
  assignmentId: string;
}) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function updateVisibility(visible: boolean) {
    if (saving) return;

    setSaving(true);
    setMessage('');
    setError('');

    try {
      const result = await backendFetch<{
        data: { show_reference_answer: boolean };
      }>(`/assignments/${assignmentId}/reference-answer`, {
        method: 'PUT',
        body: JSON.stringify({ visible }),
      });

      setMessage(
        result.data.show_reference_answer
          ? 'Đã bật. Sinh viên đã nộp bài có thể xem đáp án và chi tiết đối chiếu.'
          : 'Đã ẩn đáp án và chi tiết đối chiếu với sinh viên.',
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Chưa lưu được cài đặt. Vui lòng thử lại.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-3 text-sm">
      <p className="font-medium">Đáp án và chi tiết đối chiếu sau khi nộp bài</p>

      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={saving}
          onClick={() => void updateVisibility(true)}
          className="rounded border px-3 py-1.5 disabled:opacity-50"
        >
          Cho sinh viên xem
        </button>

        <button
          type="button"
          disabled={saving}
          onClick={() => void updateVisibility(false)}
          className="rounded border px-3 py-1.5 disabled:opacity-50"
        >
          Ẩn với sinh viên
        </button>
      </div>

      {saving && <p role="status" className="mt-1">Đang lưu…</p>}
      {message && <p role="status" className="mt-1 text-emerald-700">{message}</p>}
      {error && <p role="alert" className="mt-1 text-red-700">{error}</p>}
    </div>
  );
}