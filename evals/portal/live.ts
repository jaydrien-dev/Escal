// The live link to a machine's screen (founder, 16 Nov 2026: "an actual live screen, not a broadcast"): ONE two-way connection. The machine sends its screen as pictures, as fast as it makes them, and a person's
// mouse, scroll and keys go back the same way, so driving is as quick as the network. What may be sent is fixed here and checked again where it is used.
export interface LiveLink {
  onFrame(cb: (jpeg: Buffer) => void): void;
  onClose(cb: () => void): void;
  send(m: object): void;
  close(): void;
}

/** What a person can do on the screen. Nothing else is accepted. */
export type LiveInput =
  | { t: 'move'; x: number; y: number }
  | { t: 'down' | 'up'; x: number; y: number; b?: 'left' | 'right' | 'middle' }
  | { t: 'wheel'; dx: number; dy: number }
  | { t: 'key'; k: string; d: 'down' | 'up' }
  | { t: 'text'; s: string };

const KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Shift', 'Control', 'Alt', 'Meta', 'Space', 'Insert']);
const num = (v: unknown, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(v)) || 0));

/** A message from outside, made into a safe LiveInput or null. */
export function cleanInput(m: unknown): LiveInput | null {
  if (!m || typeof m !== 'object') return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case 'move': return { t: 'move', x: num(o.x, -10, 8000), y: num(o.y, -10, 8000) };
    case 'down': case 'up': return { t: o.t, x: num(o.x, -10, 8000), y: num(o.y, -10, 8000), b: o.b === 'right' || o.b === 'middle' ? o.b : 'left' };
    case 'wheel': return { t: 'wheel', dx: num(o.dx, -2000, 2000), dy: num(o.dy, -2000, 2000) };
    case 'key': { const k = o.k === ' ' ? 'Space' : String(o.k ?? ''); return (k.length === 1 || KEYS.has(k)) && (o.d === 'down' || o.d === 'up') ? { t: 'key', k, d: o.d } : null; }
    case 'text': return typeof o.s === 'string' && o.s ? { t: 'text', s: o.s.slice(0, 500) } : null;
    default: return null;
  }
}
