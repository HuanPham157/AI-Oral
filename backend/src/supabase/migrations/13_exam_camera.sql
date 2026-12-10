begin;

create table if not exists public.exam_camera_samples (
  attempt_id uuid not null references public.assignment_submissions(id) on delete cascade,
  sec integer not null check (sec >= 0),
  state text not null check (state in ('one', 'none', 'many')),
  primary key (attempt_id, sec)
);

alter table public.exam_camera_samples enable row level security;
revoke all on public.exam_camera_samples from public, anon, authenticated;
grant select, insert on public.exam_camera_samples to authenticated;

drop policy if exists exam_camera_read on public.exam_camera_samples;
create policy exam_camera_read on public.exam_camera_samples
for select to authenticated using (
  public.current_app_role() in ('student', 'lecturer', 'admin')
  and exists (
    select 1 from public.assignment_submissions a
    where a.id = exam_camera_samples.attempt_id
  )
);
-- SELECT ở trên kế thừa RLS của assignment_submissions trong đồ án.
drop policy if exists exam_camera_write on public.exam_camera_samples;
create policy exam_camera_write on public.exam_camera_samples
for insert to authenticated with check (
  public.current_app_role() = 'student'
  and exists (
    select 1 from public.assignment_submissions a
    where a.id = exam_camera_samples.attempt_id
      and a.student_id = (select auth.uid())
      and a.status = 'in_progress'
      and exam_camera_samples.sec < floor(extract(epoch from
        (least(now(), a.deadline_at) - a.started_at)))
  )
);

create or replace function public.exam_camera_report(p_attempt uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with attempt as (
    select greatest(0, floor(extract(epoch from
      (least(now(), a.submitted_at, a.deadline_at) - a.started_at))))::integer as duration
    from public.assignment_submissions a where a.id = p_attempt
  ), samples as (
    select s.sec, s.state from public.exam_camera_samples s, attempt a
    where s.attempt_id = p_attempt and s.sec < a.duration
  ), numbered as (
    select sec, state, sec - row_number() over (partition by state order by sec) as run
    from samples where state in ('none', 'many')
  ), events as (
    select state, min(sec) as start_sec, max(sec) + 1 as end_sec
    from numbered group by state, run
    having count(*) >= case when state = 'none' then 5 else 3 end
  )
  select jsonb_build_object(
    'duration', a.duration,
    'observed', (select count(*) from samples),
    'flagged', (select coalesce(sum(end_sec - start_sec), 0) from events),
    'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.start_sec), '[]'::jsonb)
               from events e)
  ) from attempt a;
$$;
revoke all on function public.exam_camera_report(uuid) from public, anon;
grant execute on function public.exam_camera_report(uuid) to authenticated;
commit;
