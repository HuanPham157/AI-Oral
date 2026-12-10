'use client';

import { useEffect, useRef, useState } from 'react';
import { closeCamera, openCamera, type ExamCamera } from '@/lib/exam-camera';
import { supabase } from '@/lib/supabase-browser';

import { cameraQueue } from '@/lib/exam-camera-queue';

export default function ExamWebcam({ attemptId, startedAt, deadlineAt }: { attemptId: string; startedAt?: string; deadlineAt: string | null }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [boxes, setBoxes] = useState<{ x: number; y: number; width: number; height: number }[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState('Đang mở webcam…');
  const [error, setError] = useState('');
  const [syncMessage, setSyncMessage] = useState('');

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const request = new AbortController();
    let camera: ExamCamera | undefined;
    let timer: number | undefined;
    let previousFrame = -1;
    let previousState = '';
    let previousTime = 0;
    let stateSince = 0;
    let start = Date.parse(startedAt ?? '');
    let end = deadlineAt ? Date.parse(deadlineAt) : Infinity;
    let lastSecond = -1;
    const queue = cameraQueue(attemptId);
    async function sendSamples() {
      await queue.flush();
      if (!request.signal.aborted && Number.isFinite(start)) {
        setSyncMessage(queue.size ? `Còn ${queue.size} giây quan sát đang chờ đồng bộ.` : '');
      }
    }
    const syncTimer = window.setInterval(() => void sendSamples(), 1000);
    window.addEventListener('online', sendSamples);

    function resetObservation() {
      setBoxes([]);
      previousState = '';
      setMessage('Chưa có hình ảnh để đếm khuôn mặt.');
    }

    function sample() {
      if (!camera || !video) return;
      const track = camera.stream.getVideoTracks()[0];
      if (document.hidden || !track || track.readyState !== 'live' || track.muted ||
          video.readyState < 2 || video.currentTime === previousFrame) {
        resetObservation();
        return;
      }
      previousFrame = video.currentTime;
      const now = performance.now();
      const { detections } = camera.detector.detectForVideo(video, now);
      setBoxes(detections.flatMap(({ boundingBox: box }) => box ? [{
        x: box.originX / video.videoWidth * 100,
        y: box.originY / video.videoHeight * 100,
        width: box.width / video.videoWidth * 100,
        height: box.height / video.videoHeight * 100,
      }] : []));
      const count = detections.length;
      const state = count === 0 ? 'none' : count === 1 ? 'one' : 'many';
      const wallTime = Date.now();
      const sec = Math.floor((wallTime - start) / 1000) - 1;
      if (wallTime < end && sec >= 0 && sec > lastSecond) {
        lastSecond = sec;
        queue.add(sec, state);
      }
      if (state !== previousState || now - previousTime > 1800) stateSince = now;
      previousState = state;
      previousTime = now;
      const seconds = Math.floor((now - stateSince) / 1000);
      if (count === 0 && seconds >= 5) {
        setMessage('Cảnh báo: không thấy khuôn mặt trong ít nhất 5 giây.');
      } else if (count > 1 && seconds >= 3) {
        setMessage('Cảnh báo: thấy nhiều khuôn mặt trong ít nhất 3 giây.');
      } else {
        setMessage(`Số khuôn mặt: ${count}`);
      }
    }

    function release() {
      window.clearInterval(timer);
      if (camera) closeCamera(camera);
      camera = undefined;
    }

    function tick() {
      try {
        sample();
      } catch {
        release();
        setError('Webcam mất kết nối. Hãy kiểm tra camera rồi thử lại.');
      }
    }

    setError('');
    setMessage('Đang mở webcam…');
    setSyncMessage('');
    async function loadAttemptTime() {
      if (Number.isFinite(start) || request.signal.aborted) return;
      try {
        const { data, error } = await supabase.from('assignment_submissions')
          .select('started_at,deadline_at').eq('id', attemptId).abortSignal(request.signal).single();
        if (!error && data && Number.isFinite(Date.parse(data.started_at))) {
          start = Date.parse(data.started_at);
          end = data.deadline_at ? Date.parse(data.deadline_at) : Infinity;
          return;
        }
      } catch { /* retry while this attempt is open */ }
      if (!request.signal.aborted) {
        setSyncMessage('Đang đồng bộ giờ bắt đầu lượt làm bài…');
        timeRetry = window.setTimeout(() => void loadAttemptTime(), 5000);
      }
    }
    let timeRetry: number | undefined;
    void loadAttemptTime();
    openCamera(video, request.signal).then((opened) => {
      if (request.signal.aborted) {
        closeCamera(opened);
        return;
      }
      camera = opened;
      setMessage('Đang kiểm tra hình ảnh…');
      timer = window.setInterval(tick, 500);
    }).catch((cause: unknown) => {
      if (request.signal.aborted) return;
      setError(cause instanceof DOMException && cause.name === 'NotAllowedError'
        ? 'Hãy cho phép localhost sử dụng camera rồi bấm Bật lại webcam.'
        : 'Không mở được webcam. Kiểm tra thiết bị và các tệp trong public/mediapipe.');
    });
    return () => {
      window.clearInterval(syncTimer);
      window.removeEventListener('online', sendSamples);
      window.clearTimeout(timeRetry);
      request.abort();
      release();
    };
  }, [attempt, attemptId, startedAt, deadlineAt]);

  return (
    <section className="mt-4 rounded-xl border border-gray-200 p-4">
      <h3 className="font-semibold">Webcam khi làm bài</h3>
      <div className="relative mt-2 w-full max-w-xs overflow-hidden rounded-lg bg-black">
        <video ref={videoRef} autoPlay muted playsInline className="block w-full" />
        {!error && boxes.map((box, index) => (
          <span key={index} aria-hidden="true" className="pointer-events-none absolute border-2 border-green-400"
            style={{ left: `${box.x}%`, top: `${box.y}%`, width: `${box.width}%`, height: `${box.height}%` }} />
        ))}
      </div>
      <p role="status" className="mt-2 text-sm">{error || message}</p>
      {syncMessage && <p role="status" className="mt-1 text-sm text-amber-700">{syncMessage}</p>}
      <button type="button" className="mt-2 text-sm underline" onClick={() => setAttempt(value => value + 1)}>
        Bật lại webcam
      </button>
    </section>
  );
}
