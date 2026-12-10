import type { FaceDetector } from '@mediapipe/tasks-vision';

export type ExamCamera = { stream: MediaStream; detector: FaceDetector };

export function closeCamera(camera: ExamCamera) {
  camera.stream.getTracks().forEach((track) => track.stop());
  camera.detector.close();
}

export async function openCamera(video: HTMLVideoElement, signal: AbortSignal): Promise<ExamCamera> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Hãy mở bài bằng HTTPS hoặc localhost để dùng webcam.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
  });
  const stopStream = () => {
    stream.getTracks().forEach((track) => track.stop());
    if (video.srcObject === stream) video.srcObject = null;
  };
  signal.addEventListener('abort', stopStream);
  let detector: FaceDetector | undefined;
  try {
    signal.throwIfAborted();
    video.srcObject = stream;
    await video.play();
    const { FilesetResolver, FaceDetector } = await import('@mediapipe/tasks-vision');
    const files = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
    files.assetLoaderPath = '/mediapipe/face-detector-logging.js';
    signal.throwIfAborted();
    detector = await FaceDetector.createFromOptions(files, {
      baseOptions: { modelAssetPath: '/mediapipe/blaze_face_short_range.tflite' },
      runningMode: 'VIDEO',
      minDetectionConfidence: 0.75,
    });
    signal.throwIfAborted();
    if (video.readyState < 2 || !video.videoWidth || stream.getVideoTracks()[0]?.readyState !== 'live') {
      throw new Error('Webcam chưa gửi được hình. Hãy kiểm tra thiết bị rồi bật lại.');
    }
    detector.detectForVideo(video, performance.now());
    return { stream, detector };
  } catch (error) {
    stopStream();
    detector?.close();
    throw error;
  } finally {
    signal.removeEventListener('abort', stopStream);
  }
}
