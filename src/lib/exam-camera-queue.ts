import { supabase } from './supabase-browser';

export type CameraState = 'none' | 'one' | 'many';
type Sample = { attempt_id: string; sec: number; state: CameraState };
const key = (attemptId: string) => 'aioral.camera.pending.' + attemptId;

class CameraQueue {
  private samples = new Map<number, Sample>();
  private sending?: Promise<void>;
  private retryAt = 0;
  private closed = false;
  paused = false;
  constructor(private readonly attemptId: string) {
    try {
      const stored: Sample[] = JSON.parse(sessionStorage.getItem(key(attemptId)) ?? '[]');
      for (const s of stored) {
        if (s.attempt_id === attemptId && Number.isInteger(s.sec) && s.sec >= 0 && ['none','one','many'].includes(s.state))
          this.samples.set(s.sec, s);
      }
    } catch { /* Memory remains available if browser storage is unavailable. */ }
  }
  private persist() {
    try {
      if (this.samples.size) sessionStorage.setItem(key(this.attemptId), JSON.stringify([...this.samples.values()]));
      else sessionStorage.removeItem(key(this.attemptId));
    } catch { /* Keep unsent samples in memory. */ }
  }
  add(sec: number, state: CameraState) {
    if (this.closed || this.paused || this.samples.has(sec)) return;
    this.samples.set(sec, { attempt_id: this.attemptId, sec, state });
    this.persist();
  }
  get size() { return this.samples.size; }
  async flush() {
    if (this.sending) return this.sending;
    if (!this.size || this.closed || Date.now() < this.retryAt) return;
    this.sending = this.sendBatches();
    try { await this.sending; } finally { this.sending = undefined; }
  }
  private async sendBatches() {
    const snapshot = Array.from(this.samples.values());
    for (let i = 0; i < snapshot.length && !this.closed; i += 30) {
      const batch = snapshot.slice(i, i + 30);
      try {
        const { error } = await supabase.from('exam_camera_samples')
          .upsert(batch, { onConflict: 'attempt_id,sec', ignoreDuplicates: true })
          .abortSignal(AbortSignal.timeout(5000));
        if (error) throw error;
        if (this.closed) return;
        for (const s of batch) this.samples.delete(s.sec);
        this.persist();
      } catch {
        this.retryAt = Date.now() + 5000;
        return;
      }
    }
  }
  close() {
    this.closed = true;
    this.samples.clear();
    this.persist();
  }
}

const active = new Map<string, CameraQueue>();
export function cameraQueue(attemptId: string) {
  let queue = active.get(attemptId);
  if (!queue) { queue = new CameraQueue(attemptId); active.set(attemptId, queue); }
  return queue;
}

export function completeCameraQueue(attemptId: string) {
  cameraQueue(attemptId).close();
  active.delete(attemptId);
}
