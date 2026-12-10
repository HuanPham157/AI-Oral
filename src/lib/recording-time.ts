/** Milliseconds available before an absolute deadline (Infinity for an untimed attempt). */
export function remainingRecordingMs(deadline: number, now = Date.now()) {
  return Math.max(0, deadline - now);
}

export function recordingEndsAt(deadline: number, questionSeconds: number, now = Date.now()) {
  return Math.min(deadline, now + questionSeconds * 1000);
}
