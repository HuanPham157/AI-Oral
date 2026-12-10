'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { cameraQueue, completeCameraQueue } from '@/lib/exam-camera-queue';
import { recordingEndsAt as getRecordingEndsAt, remainingRecordingMs } from '@/lib/recording-time';
import ExamWebcam from '@/components/ExamWebcam';
import StudentPageShell from '@/components/StudentPageShell';
import { backendFetch, HttpResponseError } from '@/lib/oralcheck-client';
import type { ReviewPoints } from '../../shared/review-points';
import type { ReadingAnalysis } from '../../shared/reading-analysis';

async function normalizeAudioUpload(file: File): Promise<File> {
  const type = file.type.split(';', 1)[0].trim().toLowerCase();
  if (file.name.toLowerCase().endsWith('.weba')) {
    const signature = new DataView(await file.slice(0, 4).arrayBuffer());
    if (signature.byteLength === 4 && signature.getUint32(0) === 0x1a45dfa3) {
      return new File([file], file.name.replace(/\.weba$/i, '.webm'), { type: 'audio/webm', lastModified: file.lastModified });
    }
  }
  if (type === 'audio/mp4' || !file.name.toLowerCase().endsWith('.m4a')) return file;

  // Một số trình duyệt gửi audio/x-m4a hoặc để trống MIME của tệp M4A.
  const header = await file.slice(4, 8).text();
  if (header !== 'ftyp') return file;
  return new File([file], file.name, { type: 'audio/mp4', lastModified: file.lastModified });
}

interface AssignmentQuestion {
  id: string;
  content: string;
  position: number;
  max_score: number;
  time_limit_seconds: number;
  rubric?: { id: string; criterion_text: string; max_points: number }[];
}

interface Evaluation {
  score: number;
  feedback: string;
  needs_teacher_review: boolean;
  analysis_details?: (Omit<ReadingAnalysis, 'errors'> & {
    errors: ReadingAnalysis['errors'] | null;
  }) | null;
}

interface ServerAnswer {
  id: string;
  question_id: string;
  attempt_number?: number;
  is_final?: boolean;
  status: string;
  error_message?: string | null;
  transcript: string | null;
  original_transcript: string | null;
  audio_url?: string | null;
  evaluation?: Evaluation | null;
}

interface AssignmentDetail {
  id: string;
  class_id: string;
  title: string;
  instructions: string | null;
  starts_at: string | null;
  ends_at: string | null;
  duration_minutes?: number | null;
  status: 'draft' | 'published' | 'closed' | 'archived';
  ai_workflow_ready?: boolean;
  questions: AssignmentQuestion[];
  my_submission?: null | {
    attempt_id: string;
    official?: { total_score: number | null; reviews: Record<string, { final_score: number; criterion_scores?: ReviewPoints | null; reviewer_feedback?: string | null }> };
    status: string;
    deadline_at?: string | null;
    started_at?: string;
    answers: ServerAnswer[];
    versions?: ServerAnswer[];
  };
}

interface AnswerProgress {
  submissionId?: string;
  status: 'uploading' | 'transcribing' | 'ready' | 'failed';
  transcript: string;
  originalTranscript: string;
  audioUrl?: string;
  pendingUpload?: {
    canRetry?: boolean;
    file: File;
    durationSeconds?: number;
  };
  error?: string;
  evaluation?: Evaluation | null;
}

interface Attempt {
  id: string;
  status: string;
  startedAt?: string;
  deadlineAt: string | null;
}

function formatDate(value: string | null) {
  if (!value) return 'Không giới hạn';
  return new Date(value).toLocaleString('vi-VN');
}

function progressFromServer(data: AssignmentDetail): Record<string, AnswerProgress> {
  const submission = data.my_submission;
  if (!submission) return {};

  const versions = submission.versions
    ?? submission.answers.map((answer) => ({ ...answer, is_final: true }));
  const progress: Record<string, AnswerProgress> = {};

  for (const question of data.questions) {
    const ownVersions = versions.filter((version) => version.question_id === question.id);
    const finalVersion = ownVersions.find((version) => version.is_final)
      ?? ownVersions.sort((left, right) => (right.attempt_number ?? 0) - (left.attempt_number ?? 0))[0];
    if (!finalVersion) continue;

    const answer = submission.answers.find((item) => item.id === finalVersion.id) ?? finalVersion;
    const transcript = answer.transcript ?? finalVersion.transcript ?? '';
    const status: AnswerProgress['status'] = answer.status === 'failed'
      ? 'failed'
      : transcript.trim()
        ? 'ready'
        : 'transcribing';

    progress[question.id] = {
      submissionId: answer.id,
      status,
      transcript,
      originalTranscript: answer.original_transcript ?? finalVersion.original_transcript ?? '',
      audioUrl: answer.audio_url ?? finalVersion.audio_url ?? undefined,
      error: answer.error_message ?? undefined,
      evaluation: answer.evaluation ?? null,
    };
  }
  return progress;
}

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));
}

function RecordingMicLevel({ streamRef }: { streamRef: { current: MediaStream | null } }) {
  const [level, setLevel] = useState<number | null>(null);

  useEffect(() => {
    const stream = streamRef.current;
    if (!stream || !window.AudioContext) return;

    let context: AudioContext | undefined;
    let timer: number | undefined;
    try {
      const audio = new AudioContext();
      context = audio;
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      void audio.resume().catch(() => {});
      timer = window.setInterval(() => {
        if (audio.state !== 'running') {
          setLevel(null);
          return;
        }
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const rms = Math.sqrt(sum / samples.length);
        const decibels = 20 * Math.log10(Math.max(rms, 0.001));
        setLevel(Math.round(Math.min(100, Math.max(0, (decibels + 60) * 100 / 60))));
      }, 100);
    } catch {
      // Recording can continue when the browser cannot open an audio analyser.
    }
    return () => {
      window.clearInterval(timer);
      if (context) void context.close().catch(() => {});
    };
  }, [streamRef]);

  return (
    <span className="inline-flex items-center gap-2 text-xs text-gray-700">
      {level === null ? 'Chưa đo được mức micro' : (
        <>
          Mức micro
          <meter aria-label="Mức tín hiệu micro" className="w-20" min={0} max={100} value={level} />
        </>
      )}
    </span>
  );
}

function RecordingCountdown({ endsAt }: { endsAt: number }) {
  const [remaining, setRemaining] = useState(() => Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));

  useEffect(() => {
    const timer = window.setInterval(() => {
      const secondsLeft = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setRemaining(secondsLeft);
      if (secondsLeft === 0) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [endsAt]);

  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, '0');
  return <span className="tabular-nums">còn {minutes}:{seconds}</span>;
}

export default function StudentAssignmentDetail({ assignmentId }: { assignmentId: string }) {
  const [assignment, setAssignment] = useState<AssignmentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [answers, setAnswers] = useState<Record<string, AnswerProgress>>({});
  const [starting, setStarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [openingMicQuestionId, setOpeningMicQuestionId] = useState<string | null>(null);
  const [recordingQuestionId, setRecordingQuestionId] = useState<string | null>(null);

  const [recordingEndsAt, setRecordingEndsAt] = useState(0);
  const deadline = attempt?.deadlineAt ? Date.parse(attempt.deadlineAt) : Infinity;
  const [expiredDeadline, setExpiredDeadline] = useState<number | null>(null);
  const expired = expiredDeadline === deadline;
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: number;
    function check() {
      const left = deadline - Date.now();
      if (left <= 0) setExpiredDeadline(deadline);
      else timer = window.setTimeout(check, Math.min(left, 2_147_483_647));
    }
    check();
    return () => window.clearTimeout(timer);
  }, [deadline]);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const autoStopRef = useRef<number | null>(null);
  const recordingStartedAtRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const localUrlsRef = useRef<Set<string>>(new Set());
  const answersRef = useRef(answers);
  const mountedRef = useRef(true);
  const lifecycleRef = useRef(0);

  const applyAssignment = useCallback((data: AssignmentDetail) => {
    setAssignment(data);
    const submission = data.my_submission;
    if (!submission) {
      setAttempt(null);
      setAnswers({});
      return;
    }
    setAttempt({
      id: submission.attempt_id,
      status: submission.status,
      startedAt: submission.started_at,
      deadlineAt: submission.deadline_at ?? null,
    });
    setAnswers(progressFromServer(data));
  }, []);

  const updateAnswer = useCallback((questionId: string, patch: Partial<AnswerProgress>) => {
    setAnswers((current) => ({
      ...current,
      [questionId]: {
        ...(current[questionId] ?? {
          status: 'uploading' as const,
          transcript: '',
          originalTranscript: '',
        }),
        ...patch,
      },
    }));
  }, []);

  const confirmedRef = useRef<Record<string, AnswerProgress>>({});
  const restoreSelected = useCallback(async (questionId: string, failedId: string | undefined, reason: string) => {
    const lifecycle = lifecycleRef.current;
    const { data } = await backendFetch<{ data: AssignmentDetail }>(`/assignments/${assignmentId}`);
    if (!mountedRef.current || lifecycle !== lifecycleRef.current) return false;
    const selected = progressFromServer(data)[questionId];
    if (!selected || selected.status !== 'ready' || selected.submissionId === failedId) return false;
    updateAnswer(questionId, { ...selected, pendingUpload: undefined,
      error: reason + ' Bản ghi đã xác nhận vẫn sẵn sàng để nộp.' });
    return true;
  }, [assignmentId, updateAnswer]);

  const watchTranscription = useCallback(async (questionId: string, submissionId: string, request: boolean) => {
    const lifecycle = lifecycleRef.current;
    updateAnswer(questionId, { status: 'transcribing', error: undefined });
    try {
      if (request) {
        await backendFetch(`/submissions/${submissionId}/transcribe`, { method: 'POST' });
      }

      while (mountedRef.current && lifecycle === lifecycleRef.current) {
        const { data } = await backendFetch<{ data: {
          status: string;
          error_message: string | null;
          transcript: string | null;
        } }>(`/submissions/${submissionId}/status`);
        if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;

        const transcript = data.transcript ?? '';
        const failed = data.status === 'failed' && !transcript.trim();
        if (failed && await restoreSelected(questionId, submissionId, data.error_message ?? 'Bản ghi mới chưa xử lý được.')) return;
        updateAnswer(questionId, {
          status: failed ? 'failed' : transcript.trim() ? 'ready' : 'transcribing',
          transcript,
          originalTranscript: transcript,
          error: failed ? data.error_message ?? 'Không thể tạo transcript.' : undefined,
        });
        if (transcript.trim() || failed) return;
        await wait(2000);
      }

    } catch (error) {
      if (mountedRef.current && lifecycle === lifecycleRef.current) {
        const reason = error instanceof Error ? error.message : 'Không thể tạo transcript.';
        if (await restoreSelected(questionId, submissionId, reason).catch(() => false)) return;
        if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;
        const previous = confirmedRef.current[questionId];
        if (previous && previous.submissionId !== submissionId) {
          updateAnswer(questionId, { ...previous, pendingUpload: undefined, error: reason + ' Đang giữ bản ghi đã xác nhận.' });
        } else updateAnswer(questionId, { status: 'failed', error: reason });
      }
    }
  }, [restoreSelected, updateAnswer]);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    confirmedRef.current = {};
    const lifecycle = ++lifecycleRef.current;
    mountedRef.current = true;
    let active = true;
    const localUrls = localUrlsRef.current;
    backendFetch<{ data: AssignmentDetail }>(`/assignments/${assignmentId}`)
      .then(({ data }) => {
        if (!active) return;
        applyAssignment(data);
        if (data.my_submission?.status === 'in_progress') {
          const versions = data.my_submission.versions ?? [];
          const progress = progressFromServer(data);
          for (const question of data.questions) {
            const latest = versions.filter(v => v.question_id === question.id)
              .sort((a, b) => (b.attempt_number ?? 0) - (a.attempt_number ?? 0))[0];
            if (latest && latest.id !== progress[question.id]?.submissionId && !latest.transcript && latest.status !== 'failed') {
              updateAnswer(question.id, { submissionId: latest.id, audioUrl: latest.audio_url ?? undefined, transcript: '', originalTranscript: '' });
              void watchTranscription(question.id, latest.id, false);
            }
          }
          for (const [questionId, answer] of Object.entries(progressFromServer(data))) {
            if (answer.submissionId && answer.status === 'transcribing') {
              void watchTranscription(questionId, answer.submissionId, false);
            }
          }
        }
      })
      .catch((error) => {
        if (active) setErrorMessage(error instanceof Error ? error.message : 'Không thể tải nội dung bài tập.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      mountedRef.current = false;
      if (lifecycleRef.current === lifecycle) lifecycleRef.current += 1;
      if (autoStopRef.current !== null) window.clearTimeout(autoStopRef.current);
      const recorder = mediaRecorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
      }
      mediaRecorderRef.current = null;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      localUrls.forEach((url) => URL.revokeObjectURL(url));
      localUrls.clear();
    };
  }, [assignmentId, applyAssignment, updateAnswer, watchTranscription]);

  const phase: 'intro' | 'working' | 'submitted' = !attempt
    ? 'intro'
    : attempt.status === 'in_progress'
      ? 'working'
      : 'submitted';

  async function startExam() {
    const lifecycle = lifecycleRef.current;
    setStarting(true);
    setErrorMessage('');
    try {
      const { data } = await backendFetch<{ data: { attempt_id: string; status: string; started_at: string; deadline_at: string | null } }>(
        `/assignments/${assignmentId}/start`,
        { method: 'POST' },
      );
      if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;
      setAttempt({ id: data.attempt_id, status: data.status, startedAt: data.started_at, deadlineAt: data.deadline_at });
    } catch (error) {
      if (mountedRef.current && lifecycle === lifecycleRef.current) {
        setErrorMessage(error instanceof Error ? error.message : 'Không thể bắt đầu làm bài.');
      }
    } finally {
      if (mountedRef.current && lifecycle === lifecycleRef.current) setStarting(false);
    }
  }

  async function uploadAnswer(question: AssignmentQuestion, selectedFile: File, durationSeconds?: number) {
    if (selectedFile.size === 0 || selectedFile.size > 25 * 1024 * 1024) {
      setErrorMessage('Tệp âm thanh phải lớn hơn 0 và không vượt quá 25 MB.');
      return;
    }
    let file: File;
    try {
      file = await normalizeAudioUpload(selectedFile);
    } catch {
      setErrorMessage('Không đọc được tệp âm thanh. Vui lòng chọn lại tệp.');
      return;
    }
    const mimeType = file.type.split(';', 1)[0].trim().toLowerCase();
    if (!['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg'].includes(mimeType)) {
      setErrorMessage('Định dạng âm thanh chưa được hỗ trợ. Hãy dùng WebM, WAV, MP3, M4A hoặc OGG.');
      return;
    }

    setErrorMessage('');
    const lifecycle = lifecycleRef.current;
    const previousAnswer = answersRef.current[question.id];
    if (previousAnswer?.status === 'ready') confirmedRef.current[question.id] = previousAnswer;
    const audioUrl = URL.createObjectURL(file);
    localUrlsRef.current.add(audioUrl);
    updateAnswer(question.id, {
      submissionId: undefined,
      status: 'uploading',
      audioUrl,
      pendingUpload: { file, durationSeconds },
      error: undefined,
      transcript: '',
      originalTranscript: '',
      evaluation: null,
    });

    try {
      const form = new FormData();
      form.append('question_id', question.id);
      form.append('audio', file);
      if (durationSeconds) form.append('duration_seconds', String(durationSeconds));
      const { data } = await backendFetch<{ data: { id: string; transcription_queued: boolean } }>(
        `/assignments/${assignmentId}/answers`,
        { method: 'POST', body: form },
      );
      if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;
      updateAnswer(question.id, {
        submissionId: data.id,
        status: 'transcribing',
        pendingUpload: undefined,
      });
      void watchTranscription(question.id, data.id, !data.transcription_queued);
        } catch (error) {
      if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;

      const reason = error instanceof Error
        ? error.message
        : 'Không thể tải bản ghi âm lên.';

      if (previousAnswer?.status === 'ready' && previousAnswer.transcript.trim()) {
        if (await restoreSelected(question.id, undefined, reason).catch(() => false)) return;
        // A network failure may also prevent reloading; keep the confirmed local preview.
        updateAnswer(question.id, { ...previousAnswer, pendingUpload: undefined,
          error: reason + ' Bản ghi trước vẫn được giữ. Khi nộp, hệ thống sẽ kiểm tra lại phiên bản.' });
        return;
      }
      updateAnswer(question.id, {
        status: 'failed',
        error: `${reason} Bản ghi vẫn còn trong tab này.`,
        audioUrl,
        pendingUpload: {
          file,
          durationSeconds,
          canRetry: !(error instanceof HttpResponseError && [400, 403, 404, 409, 413, 415, 422].includes(error.status)),
        },
      });
    }
  }
  async function startRecording(question: AssignmentQuestion) {
    if (remainingRecordingMs(deadline) === 0) {
      setErrorMessage('Đã hết thời gian làm bài.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setErrorMessage('Trình duyệt không hỗ trợ ghi âm. Hãy dùng Chrome, Edge hoặc Firefox mới qua HTTPS/localhost.');
      return;
    }

    setErrorMessage('');
    const lifecycle = lifecycleRef.current;
    setOpeningMicQuestionId(question.id);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current || lifecycle !== lifecycleRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const endsAt = getRecordingEndsAt(deadline, question.time_limit_seconds);
      if (remainingRecordingMs(endsAt) === 0) {
        stream.getTracks().forEach((track) => track.stop());
        setOpeningMicQuestionId(null);
        setErrorMessage('Đã hết thời gian trong lúc mở micro.');
        return;
      }
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
        .find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = recorder;
      recorder.onstart = (event) => {
        recordingStartedAtRef.current = event.timeStamp;
      };
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        if (mountedRef.current && lifecycle === lifecycleRef.current) {
          setErrorMessage('Có lỗi khi ghi âm. Hãy kiểm tra micro rồi thử lại.');
        }
      };
      recorder.onstop = (event) => {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        mediaRecorderRef.current = null;
        setRecordingQuestionId(null);
        if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;
        const type = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type });
        if (!blob.size) {
          setErrorMessage('Bản ghi trống. Hãy kiểm tra micro rồi ghi lại.');
          return;
        }
        const extension = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const file = new File([blob], `answer-${question.id}.${extension}`, { type });
        const duration = Math.max(1, Math.round((event.timeStamp - recordingStartedAtRef.current) / 1000));
        void uploadAnswer(question, file, Math.min(duration, question.time_limit_seconds));
      };
      recorder.start();
      setRecordingEndsAt(endsAt);
      setOpeningMicQuestionId(null);
      setRecordingQuestionId(question.id);
      autoStopRef.current = window.setTimeout(stopRecording, remainingRecordingMs(endsAt));
    } catch (error) {
      if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setOpeningMicQuestionId(null);
      setRecordingQuestionId(null);
      const reason = error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Bạn chưa cấp quyền dùng micro.'
        : error instanceof DOMException && error.name === 'NotFoundError'
          ? 'Không tìm thấy micro.'
          : 'Không thể mở micro. Hãy kiểm tra quyền truy cập và thử lại.';
      setErrorMessage(reason);
    }
  }

  function stopRecording() {
    if (autoStopRef.current !== null) {
      window.clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }

  async function submitExam() {
    if (!attempt || !assignment || submitting || recordingQuestionId) return;
    const selected = assignment.questions.map((question) => ({
      question,
      answer: answers[question.id],
    }));
    if (selected.some(({ answer }) => !answer?.submissionId || !answer.transcript.trim())) {
      setErrorMessage('Mỗi câu cần có bản ghi âm và transcript trước khi nộp.');
      return;
    }

    const lifecycle = lifecycleRef.current;
    setSubmitting(true);
    setErrorMessage('');
    const queue = cameraQueue(attempt.id);
    queue.paused = true;
    try {
      await Promise.race([queue.flush(), wait(5000)]);
      if (queue.size && !window.confirm(`Còn ${queue.size} giây webcam chưa đồng bộ. Nộp ngay với phần dữ liệu đã lưu? Chọn Hủy để chờ mạng và thử lại.`)) return;
      const { data } = await backendFetch<{ data: { grading_queued: number } }>(`/assignments/${assignmentId}/submit`, {
        method: 'POST',
        body: JSON.stringify({ assignment_submission_id: attempt.id, answer_ids: selected.map(item => item.answer!.submissionId) }),
      });
      if (!mountedRef.current || lifecycle !== lifecycleRef.current) return;
      completeCameraQueue(attempt.id);
      setAttempt((current) => current ? { ...current, status: 'submitted' } : current);
      if (data.grading_queued < selected.length) {
        setErrorMessage(`Đã nộp bài nhưng chỉ ${data.grading_queued}/${selected.length} câu được đưa vào hàng đợi chấm. Hệ thống sẽ tự kiểm tra và đưa các câu còn thiếu vào hàng đợi.`);
      }
    } catch (error) {
      if (mountedRef.current && lifecycle === lifecycleRef.current) {
        setErrorMessage(error instanceof Error ? error.message : 'Không thể nộp bài.');
      }
    } finally {
      queue.paused = false;
      if (mountedRef.current && lifecycle === lifecycleRef.current) setSubmitting(false);
    }
  }

  useEffect(() => {
    if (phase !== 'submitted') return;
    let active = true;
    let polling = false;
    let retryAfter = 0;

    async function pollForGrades() {
      if (polling || Date.now() < retryAfter) return;
      polling = true;
      try {
        const pending = Object.values(answersRef.current)
          .filter((answer) => answer.submissionId && !answer.evaluation && answer.status !== 'failed');
        if (!pending.length) {
          window.clearInterval(timer);
          return;
        }

        const statuses = await Promise.all(pending.map((answer) =>
          backendFetch<{ data: { graded: boolean; status: string; error_message?: string | null } }>(`/submissions/${answer.submissionId}/status`),
        ));
        if (!active) return;
        if (retryAfter) { retryAfter = 0; setErrorMessage(''); }
        const settled = statuses.every(({ data }) => data.graded || data.status === 'failed');
        if (settled) {
          const { data } = await backendFetch<{ data: AssignmentDetail }>(`/assignments/${assignmentId}`);
          if (active) applyAssignment(data);
          window.clearInterval(timer);
        }
      } catch {
        if (active) {
          setErrorMessage('Kết nối bị gián đoạn. Đang tự kiểm tra lại điểm…');
          retryAfter = Date.now() + 10000;
        }
      } finally {
        polling = false;
      }
    }

    const timer = window.setInterval(() => void pollForGrades(), 3000);
    void pollForGrades();
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [phase, assignmentId, applyAssignment]);

  const questions = assignment?.questions ?? [];
  const readyCount = questions.filter((question) =>
    Boolean(
      answers[question.id]?.submissionId
      && answers[question.id]?.transcript.trim()
      && answers[question.id]?.status !== 'uploading'
      && answers[question.id]?.status !== 'transcribing',
    ),
  ).length;
  const canSubmit = phase === 'working'
    && questions.length > 0
    && readyCount === questions.length
    && recordingQuestionId === null
    && openingMicQuestionId === null
    && !submitting;

  return (
    <StudentPageShell currentPage="classes" breadcrumb={assignment?.title ?? 'Đề bài'}>
      <div className="mx-auto max-w-4xl">
        <Link href="/student/classes" className="text-sm font-medium text-gray-600 hover:text-black">
          ← Quay lại lớp học
        </Link>

        {loading && <p className="mt-6 text-sm text-gray-500">Đang tải đề bài...</p>}
        {errorMessage && (
          <p role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            {errorMessage}
          </p>
        )}

        {!loading && assignment && (
          <>
            <header className="mt-5 rounded-2xl border border-gray-200 bg-white p-6 sm:p-8">
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${
                phase === 'submitted' ? 'bg-emerald-50 text-emerald-800'
                  : phase === 'working' ? 'bg-sky-50 text-sky-800'
                    : 'bg-gray-100 text-gray-700'
              }`}>
                {phase === 'submitted' ? 'Đã nộp bài' : phase === 'working' ? 'Đang làm bài' : 'Chưa bắt đầu'}
              </span>
              <h1 className="mt-4 text-2xl font-bold text-gray-900 sm:text-3xl">{assignment.title}</h1>
              <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-gray-500">Bắt đầu</dt>
                  <dd className="mt-1 font-medium text-gray-800">{formatDate(assignment.starts_at)}</dd>
                </div>
                <div>
                  <dt className="text-gray-500">Hạn nộp</dt>
                  <dd className="mt-1 font-medium text-gray-800">{formatDate(assignment.ends_at)}</dd>
                </div>
              </dl>
              {assignment.instructions && (
                <div className="mt-6 border-t border-gray-100 pt-5">
                  <h2 className="text-sm font-semibold text-gray-900">Hướng dẫn</h2>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-gray-700">{assignment.instructions}</p>
                </div>
              )}
            </header>

            {assignment.ai_workflow_ready === false && (
              <p role="status" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                Máy chủ chưa sẵn sàng cho luồng AI. Quản trị viên cần áp dụng các migration bài nộp và chấm điểm.
              </p>
            )}

            <section className="mt-7">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-gray-900">Câu hỏi vấn đáp</h2>
                  <p className="mt-1 text-sm text-gray-500">
                    Xem yêu cầu của từng câu, sau đó ghi âm hoặc tải tệp âm thanh lên.
                  </p>
                </div>
                <span className="text-xs font-medium text-gray-500">{questions.length} câu hỏi</span>
              </div>

              {phase === 'intro' && (
                <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50 p-4">
                  <p className="text-sm text-sky-900">Bấm bắt đầu trước khi ghi âm. Mỗi bản ghi sẽ được chuyển thành văn bản và đưa qua AI chấm theo rubric.</p>
                  <button
                    type="button"
                    disabled={starting || assignment.status !== 'published' || assignment.ai_workflow_ready === false}
                    onClick={() => void startExam()}
                    className="mt-3 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-gray-300"
                  >
                    {starting ? 'Đang bắt đầu...' : 'Bắt đầu làm bài'}
                  </button>
                </div>
              )}
              
              {phase === 'working' && attempt && <ExamWebcam attemptId={attempt.id} startedAt={attempt.startedAt} deadlineAt={attempt.deadlineAt} />}              
              {phase === 'working' && expired && (
                <p role="status" className="mt-3 text-sm">Đã hết thời gian ghi âm. Hãy kiểm tra các câu đã lưu để nộp bài.</p>
              )}
              <ol className="mt-4 space-y-3">
                {questions.map((question) => {
                  const answer = answers[question.id];
                  const officialReview = answer?.submissionId ? assignment.my_submission?.official?.reviews[answer.submissionId] : undefined;
                  const isRecording = recordingQuestionId === question.id;
                  return (
                    <li key={question.id} className="rounded-xl border border-gray-200 bg-white p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-semibold text-gray-900">Câu {question.position}</h3>
                        <span className="text-xs text-gray-500">
                          {question.max_score} điểm · tối đa {Math.ceil(question.time_limit_seconds / 60)} phút ghi âm
                        </span>
                      </div>
                      <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-gray-700">{question.content}</p>
                      {!!question.rubric?.length && (
                        <div className="mt-3 rounded-lg bg-gray-50 p-3 text-sm">
                          <h4 className="font-semibold text-gray-900">Tiêu chí chấm của giảng viên</h4>
                          <ul className="mt-2 space-y-1 text-gray-700">
                            {question.rubric.map((criterion) => (
                              <li key={criterion.id} className="flex items-baseline justify-between gap-4">
                                <span className="min-w-0 whitespace-pre-wrap break-words">{criterion.criterion_text}</span>
                                <span className="shrink-0">{criterion.max_points} điểm</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {phase === 'working' && (
                        <>
                          <div className="mt-4 flex flex-wrap items-center gap-2">
                            {isRecording && <RecordingMicLevel streamRef={streamRef} />}
                            {isRecording ? (
                              <button type="button" onClick={stopRecording} className="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white">
                                Dừng ghi âm · <RecordingCountdown endsAt={recordingEndsAt} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={expired || recordingQuestionId !== null || openingMicQuestionId !== null || answer?.status === 'uploading' || answer?.status === 'transcribing'}
                                onClick={() => void startRecording(question)}
                                className="rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:bg-gray-300"
                              >
                                {openingMicQuestionId === question.id
                                  ? 'Đang mở micro...'
                                  : answer?.submissionId ? 'Ghi âm lại' : 'Ghi âm câu trả lời'}
                              </button>
                            )}
                            <label className={`rounded-lg border border-gray-300 px-4 py-2 text-xs font-semibold text-gray-700 ${
                              expired || recordingQuestionId !== null || openingMicQuestionId !== null || answer?.status === 'uploading' || answer?.status === 'transcribing' ? 'cursor-not-allowed opacity-40' : 'cursor-pointer hover:bg-gray-50'
                            }`}>
                              Tải tệp audio
                              <input
                                className="sr-only"
                                type="file"
                                accept="audio/webm,audio/wav,audio/mpeg,audio/mp4,audio/ogg,.mp3,.m4a,.wav,.ogg,.webm,.weba"
                                disabled={expired || recordingQuestionId !== null || openingMicQuestionId !== null || answer?.status === 'uploading' || answer?.status === 'transcribing'}
                                onChange={(event) => {
                                  const file = event.currentTarget.files?.[0];
                                  event.currentTarget.value = '';
                                  if (file) void uploadAnswer(question, file);
                                }}
                              />
                            </label>
                          </div>

                          {answer?.audioUrl && (
                            <audio controls src={answer.audioUrl} className="mt-3 w-full" aria-label={`Nghe lại câu ${question.position}`} />
                          )}
                          {answer?.status === 'transcribing' && (
                            <p role="status" className="mt-3 text-xs text-sky-700">Đang nhận dạng giọng nói...</p>
                          )}
                          {answer?.error && (
                            <p role="alert" className="mt-3 text-xs text-red-700">{answer.error}</p>
                          )}
                          {answer?.status === 'failed' && answer.pendingUpload && answer.audioUrl && (
                            <a href={answer.audioUrl} download={answer.pendingUpload.file.name}
                              className="mr-3 mt-2 inline-block text-xs font-semibold underline">
                              Lưu bản ghi về máy
                            </a>
                          )}
                          {answer?.status === 'failed' && answer.pendingUpload && answer.pendingUpload.canRetry !== false && (
                          <button
                            type="button"
                            disabled={recordingQuestionId !== null || openingMicQuestionId !== null}
                            onClick={() => {
                              const pending = answer.pendingUpload;
                              if (pending) {
                                void uploadAnswer(question, pending.file, pending.durationSeconds);
                              }
                            }}
                            className="mt-2 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                          >
                            Gửi lại bản ghi
                          </button>
                        )}
                          {answer?.submissionId && answer.status !== 'transcribing' && !answer.transcript.trim() && (
                            <button
                              type="button"
                              onClick={() => void watchTranscription(question.id, answer.submissionId!, true)}
                              className="mt-2 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold"
                            >
                              Thử tạo transcript lại
                            </button>
                          )}
                          {answer?.submissionId && (
                          <div className="mt-3">
                            <p className="text-xs font-semibold text-gray-600">
                              Nội dung AI nghe được
                            </p>

                            {answer.transcript.trim() ? (
                              <p className="mt-1 whitespace-pre-wrap rounded-lg border border-gray-300 p-3 text-sm leading-6">
                                {answer.transcript}
                              </p>
                            ) : (
                              <p className="mt-1 text-sm text-gray-500">
                                {answer.status === 'transcribing'
                                  ? 'Đang nhận dạng giọng nói…'
                                  : 'Chưa có bản chép cho bản ghi này.'}
                              </p>
                            )}
                          </div>
                        )}
                        </>
                      )}

                      {phase === 'submitted' && answer && (
                        <div className="mt-4 border-t border-gray-100 pt-4">
                          {answer.audioUrl && (
                            <audio controls src={answer.audioUrl} className="w-full" aria-label={`Nghe lại câu ${question.position}`} />
                          )}
                          <p className="mt-3 text-xs font-semibold text-gray-600">Transcript đã nộp</p>
                          <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-gray-700">{answer.transcript || 'Chưa có transcript.'}</p>
                          {officialReview && (
                            <section className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
                              <h4 className="font-semibold">Điểm giảng viên: {officialReview.final_score} / {question.max_score}</h4>
                              {officialReview.criterion_scores && <ul className="mt-1 list-disc pl-5">
                                {Object.entries(officialReview.criterion_scores).sort(([, a], [, b]) => a.position - b.position)
                                  .map(([id, c]) => <li key={id}>{c.text}: {c.points} / {c.max_points}</li>)}
                              </ul>}
                              {officialReview.reviewer_feedback && <p className="mt-1 whitespace-pre-wrap">{officialReview.reviewer_feedback}</p>}
                            </section>
                          )}
                          {answer.evaluation ? (
                            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                              <p className="text-sm font-semibold text-emerald-900">
                                Điểm AI đề xuất: {answer.evaluation.score} / {question.max_score}
                              </p>
                              <p className="mt-1 whitespace-pre-wrap text-sm text-emerald-900">
                                {answer.evaluation.feedback?.replace(
                                  /^Điểm AI đề xuất:\s*\d+(?:[.,]\d+)?\s*\/\s*\d+(?:[.,]\d+)?\s*\.\s*/iu,
                                  '',
                                )}
                              </p>
                              {answer.evaluation.analysis_details?.kind === 'reading' && (
  <details className="mt-3 border-t border-emerald-200 pt-2">
    <summary className="cursor-pointer text-sm font-semibold">
      Xem cách tính điểm
    </summary>

    <div className="mt-2 space-y-3 text-sm">
      <ul className="list-disc pl-5">
        {answer.evaluation.analysis_details.criteria.map((item, index) => (
          <li key={index}>
            {item.name}: {item.awarded_points.toLocaleString('vi-VN')}
            {' / '}
            {item.max_points.toLocaleString('vi-VN')} điểm
          </li>
        ))}
      </ul>

      <p>
        <strong>AI nghe được: </strong>
        {answer.evaluation.analysis_details.recognized_text}
      </p>

      {answer.evaluation.analysis_details.errors !== null && (
        <div>
          <strong>Đối chiếu với câu mẫu</strong>
          {answer.evaluation.analysis_details.errors.length === 0 ? (
            <p>Bản AI nhận dạng khớp với câu mẫu.</p>
          ) : (
            <ul className="list-disc pl-5">
              {answer.evaluation.analysis_details.errors.map((item, index) => (
                <li key={index}>
                  {item.type === 'deletion' &&
                    `Vị trí ${item.position}: thiếu tiếng “${item.reference_token}”.`}
                  {item.type === 'insertion' &&
                    `Vị trí ${item.position}: thừa tiếng “${item.recognized_token}”.`}
                  {item.type === 'substitution' &&
                    `Vị trí ${item.position}: mẫu là “${item.reference_token}”, AI nghe “${item.recognized_token}”.`}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  </details>
)}
                              {answer.evaluation.needs_teacher_review && (
                                <p className="mt-2 text-xs text-amber-800">Câu trả lời cần giảng viên xem xét.</p>
                              )}
                            </div>
                          ) : (
                            <p role={answer.status === 'failed' ? 'alert' : 'status'} className={`mt-3 text-xs ${answer.status === 'failed' ? 'text-red-700' : 'text-sky-700'}`}>
                              {answer.error ?? (answer.status === 'failed' ? 'AI chưa thể xử lý câu trả lời này.' : 'Đang chờ AI chấm câu trả lời...')}
                            </p>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>

              {phase === 'working' && (
                <div className="mt-5 rounded-xl border border-gray-200 bg-white p-4">
                  <p className="text-xs text-gray-600">{readyCount}/{questions.length} câu có audio và transcript để nộp.</p>
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={() => void submitExam()}
                    className="mt-3 rounded-lg bg-black px-5 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-gray-300"
                  >
                    {submitting ? 'Đang nộp bài...' : 'Nộp bài'}
                  </button>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </StudentPageShell>
  );
}
