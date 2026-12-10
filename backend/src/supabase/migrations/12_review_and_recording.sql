-- Preserve the selected recording until its replacement has a usable transcript.
begin;

create or replace function public.stage_submission_answer(
  p_assignment_submission_id uuid, p_question_id uuid, p_audio_storage_path text,
  p_audio_mime_type text, p_audio_size_bytes bigint, p_audio_duration_seconds integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  previous_id uuid;
  candidate_id uuid;
begin
  perform 1 from public.assignment_submissions
   where id = p_assignment_submission_id and student_id = auth.uid() and status = 'in_progress'
   for update;
  if not found then raise exception 'Active submission not found'; end if;
  select s.id into previous_id from public.submissions s
   where s.assignment_submission_id = p_assignment_submission_id and s.question_id = p_question_id and s.is_final
     and exists (select 1 from public.transcriptions t where t.submission_id = s.id and btrim(t.transcript_text) <> '');
  candidate_id := public.record_submission_answer(p_assignment_submission_id, p_question_id, p_audio_storage_path,
    p_audio_mime_type, p_audio_size_bytes, p_audio_duration_seconds);
  if previous_id is not null then
    update public.submissions set is_final = false where id = candidate_id;
    update public.submissions set is_final = true where id = previous_id;
  end if;
  return candidate_id;
end $$;

create or replace function public.promote_transcribed_recording()
returns trigger language plpgsql security definer set search_path = '' as $$
declare candidate public.submissions;
begin
  if new.is_edited or btrim(new.transcript_text) = '' then return new; end if;
  select * into candidate from public.submissions where id = new.submission_id;
  perform 1 from public.assignment_submissions where id = candidate.assignment_submission_id
    and status = 'in_progress' for update;
  if not found or candidate.is_final then return new; end if;
  if exists (select 1 from public.submissions s where s.assignment_submission_id = candidate.assignment_submission_id
    and s.question_id = candidate.question_id and s.attempt_number > candidate.attempt_number) then return new; end if;
  update public.submissions set is_final = false where assignment_submission_id = candidate.assignment_submission_id
    and question_id = candidate.question_id and is_final and id <> candidate.id;
  update public.submissions set is_final = true where id = candidate.id;
  return new;
end $$;
create or replace trigger promote_transcribed_recording after insert on public.transcriptions
for each row execute function public.promote_transcribed_recording();

-- Match what the student saw, even if another tab uploaded or selected a replacement.
create or replace function public.finalize_selected_answers(p_assignment_submission_id uuid, p_answer_ids uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare actual uuid[];
begin
  perform 1 from public.assignment_submissions where id = p_assignment_submission_id
    and student_id = auth.uid() and status = 'in_progress' for update;
  if not found then raise exception 'Active submission not found'; end if;
  select array_agg(s.id order by s.id) into actual from public.submissions s
    where s.assignment_submission_id = p_assignment_submission_id and s.is_final;
  if actual is null or actual is distinct from (select array_agg(x order by x) from unnest(p_answer_ids) x)
    or exists (select 1 from unnest(actual) x where not exists
      (select 1 from public.transcriptions t where t.submission_id=x and btrim(t.transcript_text) <> ''))
  then raise exception 'Selected answers changed'; end if;
  return public.finalize_assignment_submission(p_assignment_submission_id);
end $$;

-- A snapshot keyed by rubric ID; historical reviews retain their original text.
alter table public.grade_reviews add column if not exists criterion_scores jsonb;
create or replace function public.clear_replaced_criterion_scores()
returns trigger language plpgsql set search_path = '' as $$
begin new.criterion_scores := null; return new; end $$;
create or replace trigger clear_replaced_criterion_scores before update of final_score, reviewer_feedback
on public.grade_reviews for each row execute function public.clear_replaced_criterion_scores();

create or replace function public.review_submission_criteria(p_submission_id uuid, p_final_score numeric,
  p_reviewer_feedback text, p_score_modified boolean, p_marks jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare reviewed jsonb; snapshot jsonb; rubric_count int; match_count int; points numeric;
begin
  -- The existing review enforces ownership, publication locks and allowed totals.
  -- All validation and both writes share a transaction.
  reviewed := public.review_submission(p_submission_id,p_final_score,p_reviewer_feedback,p_score_modified);
  if jsonb_typeof(p_marks) is distinct from 'object' then raise exception 'Invalid criterion scores'; end if;
  select count(*), count(*) filter (where jsonb_typeof(p_marks->r.id::text)='number'
      and (p_marks->>r.id::text)::numeric between 0 and r.max_points
      and round((p_marks->>r.id::text)::numeric,2)=(p_marks->>r.id::text)::numeric),
    sum((p_marks->>r.id::text)::numeric),
    coalesce(jsonb_object_agg(r.id::text,jsonb_build_object('points',p_marks->r.id::text,
      'max_points',r.max_points,'text',r.criterion_text,'position',r.position)), '{}'::jsonb)
    into rubric_count,match_count,points,snapshot
    from public.rubric_criteria r join public.submissions s on s.question_id=r.question_id where s.id=p_submission_id;
  if match_count <> rubric_count or rubric_count <> (select count(*) from jsonb_object_keys(p_marks))
     or (rubric_count > 0 and points is distinct from p_final_score) then raise exception 'Invalid criterion scores'; end if;
  update public.grade_reviews set criterion_scores=snapshot where submission_id=p_submission_id;
  return jsonb_set(reviewed,'{grade_review,criterion_scores}',snapshot);
end $$;

revoke all on function public.clear_replaced_criterion_scores(), public.promote_transcribed_recording() from public,anon,authenticated;
revoke all on function public.stage_submission_answer(uuid,uuid,text,text,bigint,integer), public.finalize_selected_answers(uuid,uuid[]),
  public.review_submission_criteria(uuid,numeric,text,boolean,jsonb) from public,anon;
grant execute on function public.stage_submission_answer(uuid,uuid,text,text,bigint,integer), public.finalize_selected_answers(uuid,uuid[]),
  public.review_submission_criteria(uuid,numeric,text,boolean,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
