import { describe, expect, it } from 'vitest';
import { createGatewayEvents } from '../src/events.js';
import type { GatewayEvent } from '../src/events.js';

const ev = (n: number): GatewayEvent => ({ kind: 'call_allowed', ts: `t${n}` });

describe('GatewayEvents', () => {
  it('delivers to a subscriber registered before emission and replays history to a late one', () => {
    const bus = createGatewayEvents();
    const early: string[] = [];
    bus.subscribe((e) => early.push(e.ts));
    bus.emit(ev(1));
    const late: string[] = [];
    bus.subscribe((e) => late.push(e.ts));
    for (const e of bus.history()) late.push(e.ts);
    bus.emit(ev(2));
    expect(early).toEqual(['t1', 't2']);
    expect(late).toEqual(['t1', 't2']);
  });

  it('bounds the buffer and evicts the oldest entries', () => {
    const bus = createGatewayEvents(3);
    for (let i = 1; i <= 5; i++) bus.emit(ev(i));
    expect(bus.history().map((e) => e.ts)).toEqual(['t3', 't4', 't5']);
  });

  it('stops delivery after unsubscribe', () => {
    const bus = createGatewayEvents();
    const seen: string[] = [];
    const off = bus.subscribe((e) => seen.push(e.ts));
    bus.emit(ev(1));
    off();
    bus.emit(ev(2));
    expect(seen).toEqual(['t1']);
  });
});
