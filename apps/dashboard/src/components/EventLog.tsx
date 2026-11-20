import type { SandboxEvent } from '../api';
import { describeEvent } from '../labels';

export function dedupe(events: SandboxEvent[]): SandboxEvent[] {
  const seen = new Set<number>();
  const out: SandboxEvent[] = [];
  for (const e of events) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

export function EventLog({ events }: { events: SandboxEvent[] }) {
  return (
    <ol className="event-log" role="log" aria-live="polite" aria-label="Event log">
      {dedupe(events).map((e) => {
        const d = describeEvent(e);
        return (
          <li key={d.key} className={`event event-${d.tone}`}>
            <span className="event-label">{d.label}</span> <span className="event-text">{d.text}</span>
          </li>
        );
      })}
    </ol>
  );
}
