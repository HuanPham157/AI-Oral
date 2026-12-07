import { accuracyLabel, completionLabel, looksLikeReading, readingRubric } from '../../../shared/reading-rubric';
import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { env } from '../config/env';
import { SupabaseService } from '../common/supabase/supabase.service';
import { AiServiceError } from '../integrations/ai-service.client';
import { AsrService } from '../integrations/asr.service';
import { GraderService, type GradeResult, type GradingContext } from '../integrations/grader.service';
import { ANSWER_PROCESSING_QUEUE, type AnswerJob } from '../queue/jobs';
import { QueueService } from '../queue/queue.service';
import type { ReadingDifference } from '../../../shared/reading-analysis';

const AUDIO_BUCKET = 'oral-answers';

type AnswerRow = { id: string; question_id: string; audio_storage_path: string; status: string };
type TranscriptRow = { transcript_text: string; is_edited: boolean; confidence_score: number | null; original?: string };

type ReadingResponse = {
    transcription?: { text: string };
  alignment?: { errors: ReadingDifference[] };
  grading?: {
    status: string;
    total_score: number | null;
    score_scale: number;
    criteria: Array<{ criterion_id: string; awarded_points: number | null }>;
    feedback_summary: string;
    needs_teacher_review: boolean;
  };
};

function readingMethod(criterion: GradingContext['criteria'][number]) {
  if (criterion.id === process.env.READING_ACCURACY_ID) return 'wer_accuracy';
  if (criterion.id === process.env.READING_COMPLETION_ID) return 'completion_rate';
  const name = criterion.text.trim().normalize('NFC').toLowerCase();
  if (name === accuracyLabel.toLowerCase()) return 'wer_accuracy';
  if (name === completionLabel.toLowerCase()) return 'completion_rate';
}

async function gradeReading(db: SupabaseClient, answer: AnswerRow, context: GradingContext, transcript: string): Promise<GradeResult> {
  const reference = context.reference_answer?.trim();
  if (!reference) throw new AiServiceError('Câu đọc chưa có đoạn văn chuẩn.');

  const criteria = context.criteria.map((criterion) => {
    const method = readingMethod(criterion);
    if (!method) {
      throw new AiServiceError('Tiêu chí bài đọc chưa được cấu hình phương pháp chấm.');
    }
    return { ...criterion, scoring_method: method };
  });

  const path = answer.audio_storage_path;
  const { data: audio, error } = await db.storage.from(AUDIO_BUCKET).download(path);
  if (error || !audio) throw new AiServiceError('Không tải được bản ghi âm của bài đọc.');

  const form = new FormData();
  form.append('audio', audio, path.split('/').pop() || 'answer.webm');
  form.append('reference_text', reference);
  form.append('corrected_transcript', transcript);
  form.append('rubric_json', JSON.stringify({ question_max_score: context.max_score, criteria }));

  const url = new URL('/api/v1/readings', process.env.READING_API_URL || 'http://127.0.0.1:8002');
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(180_000) });
  } catch {
    throw new AiServiceError('Không nhận được phản hồi từ dịch vụ chấm bài đọc. Kiểm tra READING_API_URL.');
  }
  if (!response.ok) throw new AiServiceError(`Dịch vụ chấm bài đọc trả HTTP ${response.status}.`);

  const result = await response.json() as ReadingResponse;
  const grading = result?.grading;
  if (grading?.status !== 'completed' || typeof grading.total_score !== 'number' ||
      !Number.isFinite(grading.total_score) || grading.score_scale !== 10 ||
      grading.total_score < 0 || grading.total_score > grading.score_scale ||
      !Array.isArray(grading.criteria) || grading.criteria.length !== criteria.length) {
    throw new AiServiceError('Chưa có đủ điểm cho bài đọc. Giảng viên cần kiểm tra bản ghi.');
  }
  const scores = criteria.map((criterion) => {
    const row = grading.criteria.find((item) => item.criterion_id === criterion.id);
    const points = row?.awarded_points;
    if (typeof points !== 'number' || !Number.isFinite(points) || points < 0 || points > criterion.max_points) {
      throw new AiServiceError('Điểm tiêu chí bài đọc không hợp lệ.');
    }
    return {
      criterion_id: criterion.id,
      awarded_points: points,
      assessment: points === 0 ? 'incorrect' : points === criterion.max_points ? 'correct' : 'partial',
      evidence_excerpt: '',
      explanation: criterion.text,
    };
  });

  // API trả tổng trên thang 10. Với thang khác, dùng điểm đã quy đổi của từng tiêu chí.
  const suggestedScore = context.max_score === grading.score_scale
    ? grading.total_score
    : Number(scores.reduce((sum, row) => sum + row.awarded_points, 0).toFixed(2));
  return {
    suggested_score: suggestedScore,
    feedback_summary: grading.feedback_summary,
    criteria: scores,
    needs_teacher_review: grading.needs_teacher_review,
    engine: 'cheating-api-reading',
        analysis_details:
      typeof result.transcription?.text === 'string' &&
      Array.isArray(result.alignment?.errors)
        ? {
            kind: 'reading',
            recognized_text: result.transcription.text,
            criteria: scores.map((score, index) => ({
              name: criteria[index].text,
              awarded_points: score.awarded_points,
              max_points: criteria[index].max_points,
            })),
            errors: result.alignment.errors,
          }
        : undefined,
  };
}

/** Thông điệp an toàn để lưu vào submissions.error_message (người dùng sẽ đọc). */
const userMessage = (error: unknown) =>
  error instanceof AiServiceError ? error.message : 'Lỗi hệ thống khi xử lý bài làm. Vui lòng thử lại.';

/**
 * Worker xử lý queue "answer-processing": ASR (Whisper) → chấm theo rubric → lưu điểm.
 * Chạy trong process riêng (npm run worker), dùng service role nên mọi bước ghi đi qua RPC worker_* / save_ai_evaluation.
 * Trạng thái được giữ trong bảng submissions (queued → processing → queued/ready/failed) để frontend theo dõi.
 */
@Injectable()
export class GradingWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private recoveryTimer?: NodeJS.Timeout;
  private recovering = false;
  private readonly logger = new Logger(GradingWorker.name);

  constructor(
    private readonly queue: QueueService,
    private readonly supabase: SupabaseService,
    private readonly asr: AsrService,
    private readonly grader: GraderService,
  ) {}

  async onApplicationBootstrap() {
    const boss = await this.queue.getBoss();
    const concurrency = env().WORKER_CONCURRENCY;
    for (let index = 0; index < concurrency; index += 1) {
      await boss.work<AnswerJob>(ANSWER_PROCESSING_QUEUE, { batchSize: 1, pollingIntervalSeconds: 2 }, async ([job]) => {
        if (job) await this.process(job.data);
      });
    }
    this.recoveryTimer = setInterval(() => void this.recoverMissingJobs(), 60_000);
    this.recoveryTimer.unref();
    this.logger.log(`Đang lắng nghe queue "${ANSWER_PROCESSING_QUEUE}" với ${concurrency} luồng xử lý`);
  }

  onModuleDestroy() {
    clearInterval(this.recoveryTimer);
  }

  // The answer and queue live in separate transactions. Recover interrupted uploads/submits
  // after the normal enqueue has had a minute to finish.
  private async recoverMissingJobs() {
    if (this.recovering) return;
    this.recovering = true;
    try {
      const boss = await this.queue.getBoss();
      const { rows } = await boss.getDb().executeSql(`
        select s.id, (a.status <> 'in_progress') as grade, pending_edit.id is not null as regrade
        from public.submissions s
        join public.assignment_submissions a on a.id = s.assignment_submission_id
        left join lateral (
          select t.id from public.transcriptions t
          where t.submission_id = s.id and t.engine_name = 'lecturer-edit' and t.is_edited
            and t.created_at < now() - interval '1 minute'
            and not exists (select 1 from public.evaluations e where e.submission_id=s.id and e.created_at >= t.created_at)
          order by t.created_at desc limit 1
        ) pending_edit on true
        where (
          s.status = 'queued' or (s.status = 'processing' and s.ai_processing_started_at < now() - interval '15 minutes')
        ) and (
          (s.is_final and a.status in ('submitted', 'processing') and a.submitted_at < now() - interval '1 minute'
            and (pending_edit.id is not null or not exists (select 1 from public.evaluations e where e.submission_id = s.id)))
          or (a.status = 'in_progress'
            and not exists (select 1 from public.submissions newer where newer.assignment_submission_id = s.assignment_submission_id
              and newer.question_id = s.question_id and newer.attempt_number > s.attempt_number)
            and s.submitted_at < now() - interval '1 minute'
            and not exists (select 1 from public.transcriptions t where t.submission_id = s.id))
        ) and not exists (
          select 1 from pgboss.job j where j.name = $1 and j.state in ('created', 'retry', 'active')
          and j.data->>'submissionId' = s.id::text
        )
        order by s.submitted_at limit 25
      `, [ANSWER_PROCESSING_QUEUE]);
      for (const { id, grade, regrade } of rows) {
        await this.queue.enqueueAnswer({ submissionId: id, grade, requestedBy: regrade ? 'lecturer' : 'student' });
      }
    } catch {
      this.logger.warn('Chưa đồng bộ được hàng đợi. Worker sẽ tự kiểm tra lại.');
    } finally {
      this.recovering = false;
    }
  }

  /** Không ném lỗi ra ngoài: lỗi được ghi vào câu trả lời, job vẫn coi là xong (không retry tự động). */
  async process(job: AnswerJob) {
    const db = this.supabase.service();
    const started = Date.now();

    const { data: answer, error: answerError } = await db
      .from('submissions')
      .select('id,question_id,audio_storage_path,status')
      .eq('id', job.submissionId)
      .maybeSingle<AnswerRow>();
    if (answerError || !answer) {
      this.logger.warn(`Bỏ qua job: không tìm thấy câu trả lời ${job.submissionId}`);
      return;
    }

    let transcript = await this.transcriptForJob(db, answer.id, job.grade);

    if (!transcript) {
      const claimed = await this.claim(db, answer.id);
      if (!claimed) return;
      try {
        transcript = await this.runAsr(db, answer);
      } catch (error) {
        await this.fail(db, answer.id, error, 'ASR');
        return;
      }
    }
    if (!job.grade) {
      this.logger.log(`ASR xong ${answer.id} trong ${Date.now() - started} ms`);
      return;
    }

    const studentId = await this.claim(db, answer.id);
    if (!studentId) return;
    try {
      // A lecturer may have saved a correction while the job was waiting to claim this answer.
      const latest = await this.transcriptForJob(db, answer.id, true);
      await this.runGrading(db, studentId, answer, latest ?? transcript);
      this.logger.log(`Chấm xong ${answer.id} (${job.requestedBy}) trong ${Date.now() - started} ms`);
    } catch (error) {
      await this.fail(db, answer.id, error, 'chấm điểm');
    }
  }

  private async transcriptForJob(
    db: SupabaseClient,
    submissionId: string,
    useLecturerEdit: boolean,
  ): Promise<TranscriptRow | null> {
    let edited: TranscriptRow | null = null;
    if (useLecturerEdit) {
      const { data, error } = await db
        .from('transcriptions')
        .select('transcript_text,is_edited,confidence_score')
        .eq('submission_id', submissionId)
        .eq('engine_name', 'lecturer-edit')
        .eq('is_edited', true)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle<TranscriptRow>();

      if (error) throw new Error('Không đọc được bản chép do giảng viên sửa.');
      if (data?.transcript_text.trim()) edited = data;
    }

    const { data, error } = await db
      .from('transcriptions')
      .select('transcript_text,is_edited,confidence_score')
      .eq('submission_id', submissionId)
      .eq('is_edited', false)
      .is('edited_by', null)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle<TranscriptRow>();

    if (error) throw new Error('Không đọc được bản chép gốc của bản ghi.');
    if (edited) return { ...edited, confidence_score: data?.confidence_score ?? null, original: data?.transcript_text };
    return data?.transcript_text.trim() ? data : null;
  }

  /** Giành quyền xử lý (status → processing). Trả student_id, hoặc null nếu job khác đang xử lý câu này. */
  private async claim(db: SupabaseClient, submissionId: string): Promise<string | null> {
    const { data, error } = await db.rpc('worker_claim_answer', { p_submission_id: submissionId });
    if (error) {
      this.logger.error(`Không claim được ${submissionId} (code ${error.code ?? 'unknown'}). Đã chạy migration 012?`);
      return null;
    }
    if (!data) this.logger.warn(`Bỏ qua ${submissionId}: đang được xử lý hoặc không ở trạng thái chờ`);
    return data ? String(data) : null;
  }

  private async runAsr(db: SupabaseClient, answer: AnswerRow): Promise<TranscriptRow> {
    const { data: audio, error: audioError } = await db.storage.from(AUDIO_BUCKET).download(answer.audio_storage_path);
    if (audioError || !audio) throw new AiServiceError('Không thể tải audio bài nộp từ kho lưu trữ');

    const { data: question } = await db.from('questions').select('content').eq('id', answer.question_id).maybeSingle();
    const result = await this.asr.transcribe(audio, answer.audio_storage_path.split('/').pop() ?? 'answer.webm', {
      language: 'vi',
      prompt: question?.content ? String(question.content) : undefined,
    });

    const { error } = await db.rpc('worker_save_transcription_details', {
      p_segments: result.segments,
      p_confidence_score: result.confidence,
      p_submission_id: answer.id,
      p_transcript_text: result.transcript,
      p_engine_name: result.engine,
      p_language_code: 'vi',
    });
    if (error) {
      this.logger.error(`Không lưu được transcript ${answer.id} (code ${error.code ?? 'unknown'})`);
      throw new AiServiceError('Không thể lưu transcript');
    }
    return { transcript_text: result.transcript, is_edited: false, confidence_score: result.confidence };
  }

  private async runGrading(db: SupabaseClient, studentId: string, answer: AnswerRow, transcript: TranscriptRow) {
    const submissionId = answer.id;
    const { data: context, error: contextError } = await db.rpc('get_submission_grading_context', {
      p_student_id: studentId,
      p_submission_id: submissionId,
    });
    if (contextError || !context) throw new AiServiceError('Không thể tải rubric để chấm bài');

    const gradingContext = context as GradingContext;
    // Old published reading exercises can predate the automatic rubric.
        const needsReadingRubric =
      gradingContext.question_type === 'reading' ||
      (gradingContext.question_type == null &&
        looksLikeReading(gradingContext.question, gradingContext.reference_answer));

    if (!gradingContext.criteria.length && needsReadingRubric) {
      const defaults = readingRubric(gradingContext.max_score).map(row => ({ ...row, question_id: answer.question_id }));
      const table = db.from('rubric_criteria');
      const { error } = await table.upsert(defaults, { onConflict: 'question_id,position', ignoreDuplicates: true });
      if (error) throw new AiServiceError('Không lưu được tiêu chí cho bài đọc.');
      const { data: rows, error: readError } = await table.select('id,text:criterion_text,max_points')
        .eq('question_id', answer.question_id).order('position');
      if (readError || !rows?.length) throw new AiServiceError('Không đọc được tiêu chí cho bài đọc.');
      gradingContext.criteria = rows;
    }
        const methods = gradingContext.criteria.map(readingMethod);
    const legacyReading =
      gradingContext.question_id === process.env.READING_QUESTION_ID ||
      (methods.length === 2 &&
        methods.includes('wer_accuracy') &&
        methods.includes('completion_rate'));

    const isReading =
      gradingContext.question_type === 'reading' ||
      (gradingContext.question_type == null && legacyReading);

    const result = isReading
      ? await gradeReading(db, answer, gradingContext, transcript.transcript_text)
      : await this.grader.grade(gradingContext, transcript.transcript_text, transcript.confidence_score, transcript.original);

    const evaluation = {
      p_student_id: studentId,
      p_submission_id: submissionId,
      p_transcript_text: transcript.transcript_text,
      p_engine_name: `faster-whisper-${env().WHISPER_MODEL}`,
      p_language_code: 'vi',
      p_model_name: result.engine,
      p_suggested_score: result.suggested_score,
      p_feedback_summary: result.feedback_summary,
      p_criteria: result.criteria,
      p_is_transcript_edited: transcript.is_edited,
      p_needs_teacher_review: result.needs_teacher_review,
    };
    let saved = await db.rpc('save_ai_evaluation', { ...evaluation, p_analysis_details: result.analysis_details ?? {} });
    if (saved.error?.code === 'PGRST202') {
      saved = await db.rpc('save_ai_evaluation', evaluation);
    }
    const saveError = saved.error;
    if (saveError) {
      this.logger.error(`Không lưu được kết quả AI ${submissionId} (code ${saveError.code ?? 'unknown'})`);
      throw new AiServiceError('Không thể lưu kết quả chấm AI');
    }
  }

  private async fail(db: SupabaseClient, submissionId: string, error: unknown, step: string) {
    const message = userMessage(error);
    this.logger.warn(`Lỗi ${step} ${submissionId}: ${error instanceof Error ? error.message : 'unknown'}`);
    const { error: failError } = await db.rpc('worker_fail_answer', { p_submission_id: submissionId, p_error_message: message });
    if (failError) this.logger.error(`Không đánh dấu lỗi được ${submissionId} (code ${failError.code ?? 'unknown'})`);
  }
}
