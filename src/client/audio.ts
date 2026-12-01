/** Audio procédural (Web Audio) : aucun fichier à charger. */
let ac: AudioContext | null = null, master: GainNode | null = null, noiseBuf: AudioBuffer | null = null, muted = false;
const last: Record<string, number> = {};

function gate(k: string, gap: number): boolean {
  const n = performance.now();
  if (n - (last[k] || 0) < gap) return false;
  last[k] = n;
  return true;
}
function tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0): void {
  if (!ac || !master || muted) return;
  const t = ac.currentTime + delay, o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}
function noise(dur: number, vol: number, freq: number, q: number, type: BiquadFilterType = 'bandpass', delay = 0): void {
  if (!ac || !master || !noiseBuf || muted) return;
  const t = ac.currentTime + delay, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  s.buffer = noiseBuf; f.type = type; f.frequency.value = freq; f.Q.value = q;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(g); g.connect(master);
  s.start(t); s.stop(t + dur + 0.02);
}

export const Sfx = {
  init(): void {
    if (ac) { if (ac.state === 'suspended') void ac.resume(); return; }
    try {
      ac = new AudioContext();
      master = ac.createGain();
      master.gain.value = 0.3;
      master.connect(ac.destination);
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    } catch { ac = null; }
  },
  toggle(): boolean { muted = !muted; return muted; },
  shoot(v: number, big: boolean): void {
    if (!gate('shoot', 40)) return;
    noise(big ? 0.16 : 0.07, 0.3 * v, big ? 700 : 1800, 1.2);
    tone('square', big ? 260 : 420, big ? 60 : 120, big ? 0.18 : 0.09, 0.1 * v);
  },
  hit(v: number): void { if (!gate('hit', 35)) return; tone('triangle', 320, 110, 0.06, 0.18 * v); noise(0.04, 0.1 * v, 2500, 1); },
  boom(v: number, size: number): void {
    if (!gate('boom', 60)) return;
    noise(0.25 + size * 0.4, 0.5 * v, 400, 0.7, 'lowpass');
    tone('sawtooth', 110, 30, 0.3 + size * 0.3, 0.22 * v);
  },
  levelUp(): void { [523, 659, 784].forEach((f, i) => tone('triangle', f, f * 1.01, 0.18, 0.2, i * 0.08)); },
  evolve(): void { tone('sine', 200, 1200, 0.5, 0.22); [392, 523, 659, 784].forEach((f, i) => tone('triangle', f, f, 0.3, 0.14, 0.1 + i * 0.07)); },
  death(): void { tone('sawtooth', 300, 40, 0.7, 0.25); noise(0.5, 0.3, 300, 0.7, 'lowpass'); },
};
