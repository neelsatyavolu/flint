/** Two soft notes, a fifth apart, that ring out: loud enough to notice, quiet enough for a call. */
export function chime(): void {
  if (typeof AudioContext === "undefined") return;
  const ctx = new AudioContext();
  const out = new GainNode(ctx, { gain: 0.16 });
  out.connect(new BiquadFilterNode(ctx, { type: "lowpass", frequency: 2600 })).connect(ctx.destination);
  const note = (hz: number, at: number, level: number, ring: number) => {
    const t = ctx.currentTime + at;
    const tone = new OscillatorNode(ctx, { type: "sine", frequency: hz });
    const fade = new GainNode(ctx, { gain: 0 });
    fade.gain.setValueAtTime(0, t);
    fade.gain.linearRampToValueAtTime(level, t + 0.012);
    fade.gain.exponentialRampToValueAtTime(0.0001, t + ring);
    tone.connect(fade).connect(out);
    tone.start(t);
    tone.stop(t + ring);
    return tone;
  };
  [[587.33, 0], [880, 0.14]].forEach(([hz, at]) => { note(hz!, at!, 1, 1.5); note(hz! * 2, at!, 0.18, 0.7); });
  note(440, 0.14, 0.25, 1.8).onended = () => void ctx.close();
}
