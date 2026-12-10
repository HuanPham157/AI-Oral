'use client';

import { useEffect, useState } from 'react';
import { oralcheckFetch } from '@/lib/oralcheck-client';
import { supabase } from '@/lib/supabase-browser';

type Attempt = { id: string; student_name: string | null; student_id: string; started_at: string };
type CameraReport = {
  duration: number;
  observed: number;
  flagged: number;
  events: { state: 'none' | 'many'; start_sec: number; end_sec: number }[];
};

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export function AttemptReport({ attemptId }: { attemptId: string }) {
  const [report, setReport] = useState<CameraReport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    async function load() {
      const { data, error } = await supabase.rpc('exam_camera_report', { p_attempt: attemptId });
      if (error || !data) throw new Error('Không đọc được báo cáo của lượt này.');
      if (active) setReport(data as CameraReport);
    }
    void load().catch(() => { if (active) setError('Không đọc được báo cáo của lượt này.'); });
    return () => { active = false; };
  }, [attemptId]);
  if (error) return <p role="alert">{error}</p>;
  if (!report) return <p role="status">Đang tải báo cáo…</p>;
  const missingSeconds = Math.max(0, report.duration - report.observed);

  if (!report.observed) {
    return (
      <div className="space-y-1">
        <p>Chưa có mẫu webcam cho lượt này.</p>
        <p>Thiếu dữ liệu quan sát: {missingSeconds} giây.</p>
      </div>
    );
  }

  return <div className="space-y-2">
    <div className="space-y-1">
      <p>Thời gian làm bài: {report.duration} giây</p>
      <p>Có dữ liệu webcam: {report.observed} giây</p>
      <p>Thiếu dữ liệu quan sát: {missingSeconds} giây</p>
      <p>Thời gian có cảnh báo trong phần đã quan sát: {report.flagged} giây</p>
    </div>
    {report.events.length === 0 ? <p>Chưa ghi nhận cảnh báo trong thời gian quan sát.</p> :
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Các khoảng cảnh báo tính từ lúc bắt đầu lượt thi</caption>
        <thead><tr><th>Cảnh báo</th><th>Từ</th><th>Đến</th><th>Số giây</th></tr></thead>
        <tbody>{report.events.map(event => <tr key={event.start_sec} className="border-t">
          <td className="py-1">{event.state === 'none' ? 'Không thấy khuôn mặt' : 'Có nhiều khuôn mặt'}</td>
          <td>{clock(event.start_sec)}</td><td>{clock(event.end_sec)}</td><td>{event.end_sec - event.start_sec}</td>
        </tr>)}</tbody>
      </table>}
  </div>;
}

function AttemptList({ assignmentId }: { assignmentId: string }) {
  const [attempts, setAttempts] = useState<Attempt[] | null>(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const request = new AbortController();
    oralcheckFetch<{ data: Attempt[] }>(`/api/assignments/${assignmentId}/submissions`, { signal: request.signal })
      .then(({ data }) => {
        if (!request.signal.aborted) {
          setAttempts(data);
          setSelected(data[0]?.id ?? '');
        }
      }).catch((cause: unknown) => {
        if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không tải được danh sách lượt làm bài.');
      });
    return () => request.abort();
  }, [assignmentId]);
  if (error) return <p role="alert">{error}</p>;
  if (!attempts) return <p role="status">Đang tải danh sách lượt làm bài…</p>;
  if (!attempts.length) return <p>Bài tập này chưa có lượt làm bài.</p>;
  return <div className="space-y-3">
    <label className="block">Lượt làm bài
      <select className="ml-2 max-w-full rounded border p-1" value={selected} onChange={e => setSelected(e.target.value)}>
        {attempts.map(item => <option key={item.id} value={item.id}>
          {item.student_name || item.student_id} · {new Date(item.started_at).toLocaleString('vi-VN')}
        </option>)}
      </select>
    </label>
    {selected && <AttemptReport key={selected} attemptId={selected} />}
  </div>;
}

export default function TeacherWebcamReport({ assignmentId }: { assignmentId: string }) {
  const [open, setOpen] = useState(false);
  return <section className="mt-3 text-sm">
    <button type="button" aria-expanded={open} className="rounded border px-3 py-1.5"
      onClick={() => setOpen(value => !value)}>{open ? 'Đóng báo cáo webcam' : 'Xem báo cáo webcam'}</button>
    {open && <div className="mt-3"><AttemptList key={assignmentId} assignmentId={assignmentId} /></div>}
  </section>;
}
