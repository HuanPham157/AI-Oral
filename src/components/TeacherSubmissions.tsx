'use client';

import { useEffect, useRef, useState } from 'react';
import { backendFetch } from '@/lib/oralcheck-client';
import TeacherAttemptReview, { type Attempt } from './TeacherAttemptReview';

type Student = { id: string; name: string; studentId: string };
type Props = { assignmentId: string; students: Student[]; publishedAt: string | null };
const button = 'rounded border border-gray-300 bg-white px-3 py-1.5 disabled:opacity-50';
const date = (value: string) => new Date(value).toLocaleString('vi-VN');

async function getAttempts(id: string, signal?: AbortSignal) {
  const { data } = await backendFetch<{ data: Attempt[] }>('/assignments/' + id + '/submissions', { signal });
  return data.filter(a => a.submitted_at && ['submitted', 'processing', 'graded'].includes(a.status))
    .sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at) || b.attempt_index - a.attempt_index);
}

function SubmissionList({ assignmentId, students, publishedAt: published, onPublished, busy, setBusy, onDirty, leave, afterSave }: Props & {
  onDirty: (value: boolean) => void; leave: (action: () => void, formId: string) => void; afterSave: () => boolean;
  onPublished: (value: string) => void; busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const [attempts, setAttempts] = useState<Attempt[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    getAttempts(assignmentId, abort.signal).then(items => {
      if (!abort.signal.aborted) setAttempts(items);
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [assignmentId, revision]);

  const byStudent = new Map<string, Attempt[]>();
  const roster = new Map(students.map(s => [s.id, s]));
  for (const a of attempts ?? []) {
    if (!roster.has(a.student_id)) roster.set(a.student_id, { id: a.student_id, name: a.student_name || a.student_id, studentId: '' });
    const list = byStudent.get(a.student_id) ?? [];
    list.push(a);
    byStudent.set(a.student_id, list);
  }
  const waiting = (a: Attempt[]) => a.some(t => t.status !== 'graded');
  const queue = [...byStudent.values()].filter(waiting);
  const selected = attempts?.find(a => a.id === selectedId);
  const selectedStudent = selected && roster.get(selected.student_id);
  const normalized = search.trim().toLocaleLowerCase('vi');
  const rows = [...roster.values()].filter(s => {
    const list = byStudent.get(s.id) ?? [];
    return (s.name + ' ' + s.studentId).toLocaleLowerCase('vi').includes(normalized)
      && (filter === 'all' || (filter === 'waiting' && waiting(list)) || (filter === 'missing' && !list.length)
        || (filter === 'graded' && list.length > 0 && !waiting(list)));
  });

  async function saved(next: boolean) {
    const items = await getAttempts(assignmentId);
    setAttempts(items);
    setError('');
    setMessage('Đã lưu điểm cho ' + selectedStudent?.name + '.');
    if (afterSave()) return;
    if (next) {
      const pending = items.filter(a => a.status !== 'graded');
      const other = pending.find(a => a.student_id !== selected?.student_id) ?? pending[0];
      setSelectedId(other?.id ?? '');
      if (!other) setMessage('Đã lưu điểm. Tất cả lượt đã nộp đều đã được chấm.');
    }
  }

  async function publish() {
    if (!window.confirm('Công bố điểm chính thức của bài tập này cho sinh viên?')) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await backendFetch<{ data: { results_published_at: string } }>('/assignments/' + assignmentId + '/publish', { method: 'POST' });
      onPublished(data.results_published_at);
      setMessage('Đã công bố điểm cho sinh viên.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Không công bố được điểm.'); }
    finally { setBusy(false); }
  }

  return <div className="mt-3 space-y-3 rounded-xl bg-gray-50 p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold">Bài nộp của sinh viên</h4>
      <button type="button" disabled={busy} className={button} onClick={() => { setError(''); setRevision(n => n + 1); }}>Làm mới danh sách</button>
    </div>
    {message && <p role="status" className="text-emerald-700">{message}</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {attempts === null ? !error && <p>Đang tải danh sách…</p> : <>
      <p>{byStudent.size} sinh viên đã nộp · {queue.length} còn lượt chờ chấm · {byStudent.size - queue.length} đã chấm xong · {roster.size - byStudent.size} chưa nộp</p>
      <div className="flex flex-wrap gap-2">
        <input aria-label="Tìm sinh viên" placeholder="Tìm theo tên hoặc MSSV" value={search} onChange={e => setSearch(e.target.value)} className="rounded border p-2" />
        <select aria-label="Lọc bài nộp" value={filter} onChange={e => setFilter(e.target.value)} className="rounded border p-2">
          <option value="all">Tất cả sinh viên</option><option value="waiting">Chờ chấm</option><option value="graded">Đã chấm</option><option value="missing">Chưa nộp</option>
        </select>
      </div>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><caption className="sr-only">Lượt nộp mới nhất của từng sinh viên</caption>
        <thead><tr>{['Sinh viên', 'MSSV', 'Lần nộp gần nhất', 'Điểm AI', 'Điểm giảng viên', ''].map(h => <th key={h} className="p-2">{h}</th>)}</tr></thead>
        <tbody>{rows.map(s => {
          const list = byStudent.get(s.id) ?? [];
          const a = list[0];
          const ai = a?.answers.length && a.answers.every(q => q.ai_score != null)
            ? Number(a.answers.reduce((sum, q) => sum + Number(q.ai_score), 0).toFixed(2)) : '—';
          return <tr key={s.id} className="border-t">
            <td className="p-2">{s.name}</td><td className="p-2">{s.studentId || '—'}</td><td className="p-2">{a ? date(a.submitted_at) : 'Chưa nộp'}</td>
            <td className="p-2">{ai}</td><td className="p-2">{a?.status === 'graded' ? a.total_score : '—'}</td>
            <td>{a && <button type="button" disabled={busy} className={button} onClick={() => {
              const target = filter === 'waiting' ? list.find(t => t.status !== 'graded')!.id : a.id;
              if (target !== selectedId) leave(() => { setMessage(''); setError(''); setSelectedId(target); }, 'review-' + selectedId);
            }}>{waiting(list) ? 'Chấm bài' : 'Xem lại'}</button>}</td>
          </tr>;
        })}</tbody>
      </table></div>
      {!rows.length && <p>Không có sinh viên phù hợp.</p>}
      {selected && selectedStudent && <section className="space-y-2 border-t pt-3">
        <h4 className="font-semibold">{selectedStudent.name} · {selectedStudent.studentId}</h4>
        <label>Lượt nộp <select disabled={busy} className="rounded border p-1" value={selected.id} onChange={e => { const id = e.target.value; leave(() => { setMessage(''); setSelectedId(id); }, 'review-' + selectedId); }}>
          {byStudent.get(selected.student_id)?.map(a => <option key={a.id} value={a.id}>Lượt {a.attempt_index} · {date(a.submitted_at)} · {a.status === 'graded' ? 'Đã chấm' : 'Chờ chấm'}</option>)}
        </select></label>
        <TeacherAttemptReview key={selected.id} attempt={selected} onSaved={saved} onBusy={setBusy} onDirty={onDirty}
          locked={!!published && Date.parse(selected.submitted_at) <= Date.parse(published)} />
      </section>}
      {published ? <p>Đã công bố điểm lúc {date(published)}.</p> :
        <button type="button" className={button} disabled={busy || !byStudent.size || !!queue.length} onClick={() => void publish()}>Công bố điểm</button>}
    </>}
  </div>;
}

export default function TeacherSubmissions(props: Props) {
  const [open, setOpen] = useState(false);
  const [published, setPublished] = useState(props.publishedAt);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<{ action: () => void; form: string } | null>(null);
  const transition = useRef<(() => void) | null>(null);
  const panel = useRef<HTMLElement>(null);
  function leave(action: () => void, form: string) {
    if (dirty) setPending({ action, form });
    else action();
  }
  function afterSave() {
    const action = transition.current;
    transition.current = null;
    setPending(null);
    action?.();
    return !!action;
  }
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return <section ref={panel} className="mt-3 text-sm">
    <button type="button" disabled={busy} aria-expanded={open} className={button} onClick={() => leave(() => setOpen(!open), panel.current?.querySelector('form')?.id ?? '')}>{open ? 'Đóng danh sách bài nộp' : 'Xem bài nộp'}</button>
    {pending && <div role="alert" className="my-2 space-x-2 rounded border bg-amber-50 p-3">
      <p>Điểm hoặc nhận xét đang nhập chưa được lưu.</p>
      <button type="button" className={button} disabled={busy} onClick={() => {
        const form = document.getElementById(pending.form) as HTMLFormElement | null;
        if (form?.reportValidity()) { transition.current = pending.action; form.requestSubmit(); }
      }}>Lưu và chuyển</button>
      <button type="button" className={button} disabled={busy} onClick={() => { transition.current = null; setPending(null); }}>Tiếp tục chấm</button>
      <button type="button" className={button} disabled={busy} onClick={() => {
        transition.current = null; setDirty(false); setPending(null); pending.action();
      }}>Bỏ thay đổi và chuyển</button>
    </div>}
    {open && <SubmissionList {...props} onDirty={setDirty} leave={leave} afterSave={afterSave} publishedAt={published} onPublished={setPublished} busy={busy} setBusy={setBusy} />}
  </section>;
}
