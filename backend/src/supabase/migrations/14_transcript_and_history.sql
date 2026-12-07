begin;

alter table public.transcriptions add column if not exists segments jsonb;

create or replace function public.worker_save_transcription_details(
  p_submission_id uuid, p_transcript_text text, p_engine_name text, p_language_code text,
  p_segments jsonb, p_confidence_score numeric
) returns uuid language plpgsql security definer set search_path = '' as $$
declare transcript_id uuid;
begin
  transcript_id := public.worker_save_transcription(p_submission_id, p_transcript_text, p_engine_name, p_language_code);
  update public.transcriptions set segments = p_segments, confidence_score = p_confidence_score where id = transcript_id;
  return transcript_id;
end $$;
revoke all on function public.worker_save_transcription_details(uuid,text,text,text,jsonb,numeric) from public, anon, authenticated;
grant execute on function public.worker_save_transcription_details(uuid,text,text,text,jsonb,numeric) to service_role;

create or replace function public.student_history_answers(p_answer_ids uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'transcript', (select t.transcript_text from public.transcriptions t where t.submission_id=s.id
                   order by t.created_at desc, t.id desc limit 1),
    'reference_answer', case when a.show_reference_answer and ats.status <> 'in_progress' then q.reference_answer end,
    'evaluation', case when a.results_published_at is not null and ats.status = 'graded' then
      (select jsonb_build_object('score', e.suggested_score, 'feedback', e.feedback_summary)
       from public.evaluations e where e.submission_id=s.id order by e.created_at desc, e.id desc limit 1) end
  )), '[]'::jsonb)
  from public.submissions s
  join public.assignment_submissions ats on ats.id=s.assignment_submission_id
  join public.assignments a on a.id=ats.assignment_id
  join public.questions q on q.id=s.question_id
  where public.current_app_role()='student' and ats.student_id=auth.uid()
    and public.can_view_assignment(a.id) and s.student_id=auth.uid() and s.is_final and s.id=any(p_answer_ids)
$$;
revoke all on function public.student_history_answers(uuid[]) from public, anon;
grant execute on function public.student_history_answers(uuid[]) to authenticated;

notify pgrst, 'reload schema';
commit;
