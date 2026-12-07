'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { backendFetch } from '@/lib/oralcheck-client';
import { AttemptReport } from './TeacherWebcamReport';

import type { ReviewPoints } from '../../shared/review-points';

type Criterion = { id: string; position: number; criterion_text: string; max_points: number };
type Detail = {
  answer: { id: string; status: string; error_message?: string | null };
  original_asr: { confidence_score: number | null; segments: { start_seconds: number; end_seconds: number; text: string }[] | null } | null;
  question: { content: string; position: number; max_score: number; rubric: Criterion[] };
  audio_url: string | null;
  transcription: { id: string; transcript_text: string } | null;
  graded_transcription: { id: string; transcript_text: string } | null;
  evaluation: { id: string; suggested_score: number; criteria: { criterion_id: string; awarded_points: number; evidence_excerpt?: string | null }[] } | null;
  grade_review: { final_score: number; criterion_scores?: ReviewPoints | null; reviewer_feedback: string | null } | null;
};
type Draft = { marks: string[]; comment: string };
export type Attempt = {
  id: string; student_id: string; student_name: string | null; submitted_at: string;
  attempt_index: number; total_score: number | null; status: string;
  answers: { id: string; ai_score: number | null }[];
};

function transcriptEvidence(text: string, detail: Detail) {
  const matches = (detail.evaluation?.criteria ?? []).flatMap(score => {
    const quote = score.evidence_excerpt?.trim();
    const start = quote ? text.indexOf(quote) : -1;
    if (!quote || start < 0) return [];
    const label = detail.question.rubric.find(c => c.id === score.criterion_id)?.criterion_text;
    return [{ start, end: start + quote.length, label }];
  });
  const boundaries = [...new Set([0, text.length, ...matches.flatMap(m => [m.start, m.end])])].sort((a, b) => a - b);
  return boundaries.slice(1).map((end, i) => {
    const start = boundaries[i];
    const labels = matches.filter(m => m.start <= start && end <= m.end).map(m => m.label).filter(Boolean);
    const excerpt = text.slice(start, end);
    return labels.length ? <mark key={start} title={labels.join(', ')}>{excerpt}</mark> : excerpt;
  });
}

function blankDraft(detail: Detail): Draft {
  const rubric = detail.question.rubric;
  const review = detail.grade_review;
  const feedback = review?.reviewer_feedback ?? '';
  if (rubric.length && review?.criterion_scores) {
    return { marks: rubric.map(c => {
      const entry = review.criterion_scores?.[c.id];
      return entry ? String(entry.points) : '';
    }), comment: feedback };
  }
  const lines = feedback.split('\n');
  const marks = rubric.map((c, i) => {
    const match = /^Tiêu chí (\d+): (\d+(?:\.\d+)?) \/ (\d+(?:\.\d+)?)$/.exec(lines[i] ?? '');
    return match && Number(match[1]) === c.position && Number(match[3]) === Number(c.max_points) ? match[2] : '';
  });
  if (marks.length && marks.every(Boolean)) return { marks, comment: lines.slice(marks.length).join('\n').trimStart() };
  return { marks: rubric.length ? marks.map(() => '') : [review ? String(review.final_score) : ''], comment: feedback };
}

const total = (marks: string[]) => Math.round(marks.reduce((sum, m) => sum + Number(m), 0) * 100) / 100;

export default function TeacherAttemptReview({ attempt, locked, onSaved, onBusy, onDirty }: {
  attempt: Attempt; locked: boolean; onSaved: (next: boolean) => Promise<void>; onBusy: (value: boolean) => void; onDirty: (value: boolean) => void;
}) {
  const [items, setItems] = useState<Detail[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const guard = useRef(false);
  const dirty = useRef(false);
  const setChanged = (value: boolean) => { dirty.current = value; onDirty(value); };
  const changeDraft = (id: string, value: Draft) => {
    setChanged(true);
    setDrafts(previous => ({ ...previous, [id]: value }));
  };
  const [error, setError] = useState('');
  const [camera, setCamera] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    Promise.all(attempt.answers.map(answer => backendFetch<{ data: Detail }>('/submissions/' + answer.id, { signal: abort.signal })))
      .then(responses => {
        if (abort.signal.aborted) return;
        const details = responses.map(r => r.data).sort((a, b) => a.question.position - b.question.position);
        setItems(details);
        if (!dirty.current) setDrafts(Object.fromEntries(details.map(d => [d.answer.id, blankDraft(d)])));
        setLoaded(true);
      }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [attempt]);

  const [editing, setEditing] = useState<string | null>(null);
  const [transcript, setTranscript] = useState('');
  const [working, setWorking] = useState(false);
  const abortReview = useRef<AbortController | null>(null);
  useEffect(() => () => abortReview.current?.abort(), []);

  async function regrade(detail: Detail) {
    if (guard.current || locked || !transcript.trim()) return;
    guard.current = true;
    setWorking(true);
    onBusy(true);
    setError('');
    const controller = new AbortController();
    abortReview.current = controller;
    const path = '/submissions/' + detail.answer.id;
    const signal = controller.signal;
    let finished = false;
    try {
      await backendFetch(path + '/transcript', { method: 'POST', signal, body: JSON.stringify({ transcript_text: transcript.trim() }) });
      await backendFetch(path + '/ai-grade', { method: 'POST', signal });
      for (let poll = 0; poll < 90 && !signal.aborted; poll++) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        const { data } = await backendFetch<{ data: Detail }>(path, { signal });
        if (data.answer.status === 'failed') throw new Error(data.answer.error_message || 'AI chấm lại thất bại.');
        if (data.evaluation && data.evaluation.id !== detail.evaluation?.id) {
          setItems(items => items.map(item => item.answer.id === data.answer.id ? data : item));
          if (data.graded_transcription?.transcript_text !== transcript.trim()) {
            throw new Error('Kết quả mới dùng bản chép khác. Hãy kiểm tra trước khi lưu điểm.');
          }
          finished = true;
          setEditing(null);
          return;
        }
      }
      throw new Error('Đã gửi yêu cầu chấm lại. Hãy làm mới danh sách để xem kết quả khi worker hoàn tất.');
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : 'Không chấm lại được.');
    } finally {
      guard.current = false;
      if (!signal.aborted) { setWorking(false); onBusy(!finished); }
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (guard.current || locked || editing) return;
    for (const d of items) {
      const draft = drafts[d.answer.id];
      const score = total(draft.marks);
      if (score > Number(d.question.max_score)) {
        setError('Tổng điểm vượt điểm tối đa của câu ' + d.question.position + '.');
        return;
      }
      if (d.evaluation && score !== Number(d.evaluation.suggested_score) && !draft.comment.trim()) {
        setError('Hãy ghi lý do điều chỉnh điểm cho câu ' + d.question.position + '.');
        return;
      }
    }
    const next = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'next';
    guard.current = true;
    setSaving(true);
    onBusy(true);
    setError('');
    let saved = 0;
    try {
      for (const d of items) {
        const draft = drafts[d.answer.id];
        const score = total(draft.marks);
        const marks = Object.fromEntries(d.question.rubric.map((c, i) => [c.id, Number(draft.marks[i])]));
        await backendFetch('/submissions/' + d.answer.id + '/review', { method: 'POST', body: JSON.stringify({
          final_score: score, criterion_scores: marks, reviewer_feedback: draft.comment.trim(), score_modified: !!d.evaluation && score !== Number(d.evaluation.suggested_score),
        }) });
        saved++;
      }
      setChanged(false);
      await onSaved(next);
    } catch (e) {
      setError((saved ? 'Đã lưu ' + saved + '/' + items.length + ' câu. ' : '') + (e instanceof Error ? e.message : 'Không lưu được điểm.'));
    } finally {
      guard.current = false;
      setSaving(false);
      onBusy(false);
    }
  }

  return <form id={'review-' + attempt.id} onSubmit={save} className="space-y-4 rounded-lg border bg-white p-4">
    <button type="button" className="underline" onClick={() => setCamera(!camera)}>{camera ? 'Đóng' : 'Xem'} báo cáo webcam của lượt này</button>
    {camera && <AttemptReport attemptId={attempt.id} />}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {!loaded && !error && <p>Đang tải bài nộp…</p>}
    {loaded && !items.length && <p>Lượt này chưa có câu trả lời đã nộp.</p>}
    {items.map(d => {
      const id = d.answer.id;
      const draft = drafts[id];
      const rubric = d.question.rubric;
      const fields = rubric.length ? rubric : [{ id, criterion_text: 'Điểm câu trả lời', max_points: d.question.max_score }];
      const changed = !!d.evaluation && total(draft.marks) !== Number(d.evaluation.suggested_score);
      return <fieldset key={id} disabled={locked || saving || working} className="space-y-2 border-t pt-3">
        <legend className="font-semibold">Câu {d.question.position}</legend>
        <p className="whitespace-pre-wrap">{d.question.content}</p>
        {d.audio_url && <audio className="w-full" controls preload="metadata" src={d.audio_url} />}
        <p><strong>{d.evaluation ? 'Bản chép AI đã dùng để chấm' : 'Nội dung AI nghe được'}</strong></p>
        <p className="whitespace-pre-wrap">{d.evaluation ? transcriptEvidence(d.graded_transcription?.transcript_text ?? 'Chưa xác định được bản chép của lần chấm này.', d) : (d.transcription?.transcript_text ?? 'Chưa có bản chép.')}</p>
        {d.evaluation && d.transcription && d.transcription.id !== d.graded_transcription?.id &&
          <div className="rounded border p-2"><strong>Bản chép mới nhất khác bản dùng để chấm</strong><p>{d.transcription.transcript_text}</p></div>}
        {d.original_asr?.segments?.length ? <details>
          <summary>Đoạn ghi âm theo thời gian{d.original_asr.confidence_score != null && ' · Độ tin cậy nhận dạng ' + Math.round(d.original_asr.confidence_score * 100) + '%'}</summary>
          <ul>{d.original_asr.segments.map((s, i) => <li key={i}>{s.start_seconds}–{s.end_seconds}s · {s.text}</li>)}</ul>
        </details> : null}
        {!locked && ['submitted', 'processing'].includes(attempt.status) && (editing === id ? <div className="space-y-2">
          <label className="block">Bản chép dùng để chấm lại
            <textarea maxLength={50000} className="block w-full rounded border p-2" value={transcript} onChange={e => setTranscript(e.target.value)} />
          </label>
          <button type="button" disabled={!transcript.trim()} className="rounded border px-3 py-1" onClick={() => void regrade(d)}>Lưu bản chép và chấm lại</button>
          <button type="button" className="ml-2 underline" onClick={() => { setEditing(null); onBusy(false); }}>Hủy</button>
        </div> : <button type="button" disabled={!!editing || d.answer.status === 'processing'} className="underline" onClick={() => {
          onBusy(true);
          setEditing(id);
          setTranscript(d.transcription?.transcript_text ?? '');
        }}>Sửa bản chép và chấm lại</button>)}
        {working && editing === id && <p role="status">AI đang chấm lại…</p>}
        <p>Điểm AI đề xuất: {d.evaluation?.suggested_score ?? '—'} / {d.question.max_score}</p>
        {d.grade_review && <p>Điểm giảng viên đã lưu: {d.grade_review.final_score} / {d.question.max_score}</p>}
        {fields.map((c, i) => {
          const ai = d.evaluation?.criteria.find(item => item.criterion_id === c.id);
          return <label key={c.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>{c.criterion_text}{ai && <small> · AI: {ai.awarded_points}</small>}</span>
            <span><input aria-label={'Điểm cho ' + c.criterion_text} type="number" min="0" max={c.max_points} step="0.01" required
              value={draft.marks[i]} className="w-20 rounded border p-1" onChange={e => {
                const marks = [...draft.marks];
                marks[i] = e.target.value;
                changeDraft(id, { ...draft, marks });
              }} /> / {c.max_points}</span>
          </label>;
        })}
        <p>Tổng điểm câu: {draft.marks.every(Boolean) ? total(draft.marks) : '—'} / {d.question.max_score}</p>
        <label className="block">Nhận xét{changed && ' (cần nhập khi điều chỉnh điểm AI)'}
          <textarea className="mt-1 block w-full rounded border p-2" value={draft.comment} required={changed} maxLength={4000}
            onChange={e => changeDraft(id, { ...draft, comment: e.target.value })} />
        </label>
      </fieldset>;
    })}
    {!!items.length && !locked && <div className="flex flex-wrap gap-2">
      <button disabled={saving || !!editing} className="rounded border px-3 py-2">Lưu điểm</button>
      <button disabled={saving || !!editing} value="next" className="rounded bg-gray-900 px-3 py-2 text-white">Lưu và chấm người tiếp theo</button>
    </div>}
  </form>;
}
