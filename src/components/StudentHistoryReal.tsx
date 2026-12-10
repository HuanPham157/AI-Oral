'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import StudentPageShell from '@/components/StudentPageShell';
import { backendFetch } from '@/lib/oralcheck-client';

interface HistoryAnswerItem {
  question: { id: string; content: string; position: number; max_score: number };
  answer: {
    id: string;
    status: string;
    submitted_at: string;
    audio_duration_seconds: number | null;
    audio_url: string | null;
    transcript: string | null;
    reference_answer: string | null;
    evaluation: null | {
      score: number;
      feedback: string;
    };
    grade_review: null | {
      final_score: number;
      reviewer_feedback: string | null;
      reviewed_at: string;
    };
  } | null;
}

interface HistoryAttempt {
  id: string;
  status: string;
  started_at: string;
  submitted_at: string | null;
  graded_at: string | null;
  results_published: boolean;
  attempt_index?: number;
  attempt_count?: number;
  is_best?: boolean;
  total_score: number | null;
  max_total: number;
  assignment: { id: string; title: string; ends_at: string | null } | null;
  class: { id: string; class_name: string; class_code: string } | null;
  answers: HistoryAnswerItem[];
}

export default function StudentHistoryReal() {
  const [attempts, setAttempts] = useState<HistoryAttempt[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    let active = true;
    backendFetch<{ data: HistoryAttempt[] }>('/student/history')
      .then(({ data }) => {
        if (active) setAttempts(data);
      })
      .catch((error) => {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Không thể tải lịch sử bài nộp.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const filtered = attempts.filter((item) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      (item.assignment?.title ?? '').toLowerCase().includes(q)
      || (item.class?.class_name ?? '').toLowerCase().includes(q)
      || (item.class?.class_code ?? '').toLowerCase().includes(q)
    );
  });

  const activeAttempt = filtered[selectedIdx] ?? filtered[0] ?? null;

  return (
    <StudentPageShell currentPage="history" breadcrumb="Lịch sử & Kết quả">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Lịch sử bài nộp &amp; Kết quả chấm điểm</h1>
            <p className="mt-1 text-xs text-gray-500">Xem lại bản ghi âm, transcript AI và điểm giảng viên đã duyệt.</p>
          </div>
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setSelectedIdx(0); }}
            placeholder="Tìm theo tên bài tập hoặc lớp..."
            className="w-full max-w-xs rounded-full border border-gray-300 bg-white px-4 py-2 text-xs focus:border-black focus:outline-none"
          />
        </div>

        {loading && <p className="text-sm text-gray-500">Đang tải lịch sử làm bài...</p>}
        {errorMessage && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {errorMessage}
          </p>
        )}

        {!loading && !errorMessage && filtered.length === 0 && (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center">
            <p className="text-sm text-gray-600">{search.trim() ? 'Không tìm thấy lượt làm bài phù hợp.' : 'Bạn chưa có lượt làm bài nào.'}</p>
            <Link href="/student/classes" className="mt-4 inline-flex rounded-full bg-black px-4 py-2 text-xs font-semibold text-white">
              Xem lớp học của tôi
            </Link>
          </div>
        )}

        {!loading && filtered.length > 0 && activeAttempt && (
          <div className="grid gap-6 lg:grid-cols-12">
            <aside className="space-y-2.5 lg:col-span-4">
              {filtered.map((item, idx) => {
                const active = item.id === activeAttempt.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedIdx(idx)}
                    className={`w-full rounded-2xl border p-4 text-left transition ${
                      active ? 'border-black bg-white shadow-sm ring-1 ring-black' : 'border-gray-200 bg-white hover:bg-gray-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-gray-500">
                      <span className="font-semibold">{item.class?.class_code ?? 'Lớp học'}</span>
                      <span>Lượt {item.attempt_index ?? 1}</span>
                    </div>
                    <h2 className="mt-1 font-bold text-gray-900 line-clamp-2">{item.assignment?.title ?? 'Bài tập'}</h2>
                    <div className="mt-2 flex items-center justify-between text-xs">
                      <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-700">
                        {item.results_published ? 'Đã công bố điểm' : item.status === 'graded' ? 'Đã chấm' : item.status}
                      </span>
                      <span className="font-bold text-gray-900">
                        {item.total_score !== null ? `${item.total_score}/${item.max_total}` : 'Chờ công bố'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </aside>

            <section className="space-y-4 lg:col-span-8">
              <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-4">
                  <div>
                    <span className="text-xs font-semibold text-gray-500">{activeAttempt.class?.class_name}</span>
                    <h2 className="mt-0.5 text-xl font-bold text-gray-900">{activeAttempt.assignment?.title}</h2>
                    <p className="mt-1 text-xs text-gray-500">
                      Nộp lúc: {activeAttempt.submitted_at ? new Date(activeAttempt.submitted_at).toLocaleString('vi-VN') : 'Chưa nộp'}
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="block text-[11px] text-gray-500">Điểm tổng</span>
                    <span className="text-2xl font-black text-gray-900">
                      {activeAttempt.total_score !== null ? `${activeAttempt.total_score} / ${activeAttempt.max_total}` : '—'}
                    </span>
                  </div>
                </div>

                <div className="mt-5 space-y-4">
                  {activeAttempt.answers.map(({ question, answer }) => (
                    <article key={question.id} className="rounded-xl border border-gray-200 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-gray-900">Câu {question.position} ({question.max_score} điểm)</h3>
                        {answer?.grade_review ? (
                          <span className="rounded-full bg-emerald-100 px-3 py-0.5 text-xs font-bold text-emerald-800">
                            Điểm chính thức: {answer.grade_review.final_score}/{question.max_score}
                          </span>
                        ) : answer?.evaluation ? (
                          <span className="rounded-full bg-indigo-50 px-3 py-0.5 text-xs font-semibold text-indigo-700">
                            AI đề xuất: {answer.evaluation.score}/{question.max_score}
                          </span>
                        ) : (
                          <span className="rounded-full bg-gray-100 px-3 py-0.5 text-xs text-gray-600">
                            {answer?.status ?? 'Chưa có câu trả lời'}
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-gray-700 whitespace-pre-wrap">{question.content}</p>

                      {answer?.audio_url && <audio controls src={answer.audio_url} className="w-full" />}

                      {answer?.transcript && (
                        <div className="rounded-lg bg-gray-50 p-3 text-xs">
                          <span className="font-semibold text-gray-600 block mb-1">Transcript bài nói:</span>
                          <p className="text-gray-800 whitespace-pre-wrap">{answer.transcript}</p>
                        </div>
                      )}

                      {answer?.evaluation?.feedback && (
                        <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 p-3 text-xs text-indigo-900">
                          <span className="font-semibold block mb-1">Nhận xét AI:</span>
                          <p>{answer.evaluation.feedback}</p>
                        </div>
                      )}

                      {answer?.grade_review?.reviewer_feedback && (
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                          <span className="font-semibold block mb-1">Nhận xét giảng viên:</span>
                          <p>{answer.grade_review.reviewer_feedback}</p>
                        </div>
                      )}

                      {answer?.reference_answer && (
                        <div className="rounded-lg border border-gray-200 bg-white p-3 text-xs text-gray-700">
                          <span className="font-semibold block mb-1">Đáp án tham khảo:</span>
                          <p className="whitespace-pre-wrap">{answer.reference_answer}</p>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </StudentPageShell>
  );
}
