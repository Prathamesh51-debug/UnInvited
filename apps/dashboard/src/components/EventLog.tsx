import type { SandboxEvent } from '../api';
import { describeEvent, type EventDescription } from '../labels';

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

function Codes({ reasons }: { reasons: string[] }) {
  if (reasons.length === 0) return null;
  return (
    <>
      {' '}
      <code>[{reasons.join(', ')}]</code>
    </>
  );
}

/** One newspaper brief (port map rows E2 to E4). Every value is a React text child. */
function EventLine({ d }: { d: EventDescription }) {
  const { n, subject, verdict, reasons, chain } = d.parts;
  const num = n !== undefined && (
    <>
      <span className="n">{n}</span>{' '}
    </>
  );
  if (verdict === undefined) {
    // "Run started: ...", "A invite A: ...", and "B narrow ..." already name the event, so the
    // label isn't printed a second time in front of them.
    const repeats = subject.toLowerCase().includes(d.label.toLowerCase());
    return (
      <li className={`event event-${d.tone}`}>
        {num}
        {repeats ? null : (
          <>
            <span className="event-label">{d.label}</span>{' '}
          </>
        )}
        <span className="event-text">{subject}</span>
        <Codes reasons={reasons} />
      </li>
    );
  }
  return (
    <li className={`event event-${d.tone}`}>
      {num}
      <span className="event-text">{subject}:</span> <b className="v">{verdict}</b> (
      <span className="event-label">{d.label}</span>)
      <Codes reasons={reasons} />
      {chain !== undefined && (
        <>
          {' '}
          <span className="chain">{chain}</span>
        </>
      )}
    </li>
  );
}

export function EventLog({ events }: { events: SandboxEvent[] }) {
  return (
    <section className="card log" hidden={events.length === 0}>
      <span className="up" aria-hidden="true"></span>
      <h2>Event log</h2>
      <div className="event-log" role="log" aria-live="polite" aria-label="Event log">
        <ol className="evs">
          {dedupe(events).map((e) => {
            const d = describeEvent(e);
            return <EventLine key={d.key} d={d} />;
          })}
        </ol>
      </div>
    </section>
  );
}
