import { Fragment, useId, type ReactNode } from 'react';
import type { AgentId } from '@uninvited/scenarios/trace';
import { STATE_LABEL, type CallEdge, type GraphAgent, type GraphModel, type TargetId } from '../model/graph';
import { ROOM_LABEL, type RoomId } from '../model/rooms';

// Layout constants: v02's coordinates in a 640 by 360 viewBox (port map rows G3 to G14).

type PinClass = 'pin-r' | 'pin-b' | 'pin-y' | 'pin-g';
type Point = readonly [number, number];

const HOST = { x: 10, y: 150, w: 82, h: 58, transform: 'rotate(-4 51 178)', pin: [51, 152] as Point };

interface Slot {
  /** Top-left corner of the clipping. */
  x: number;
  y: number;
  transform: string;
  pin: Point;
  pinClass: PinClass;
}

const SLOTS: Record<AgentId, Slot> = {
  A: { x: 128, y: 152, transform: 'rotate(3 156 179)', pin: [156, 154], pinClass: 'pin-b' },
  B: { x: 228, y: 150, transform: 'rotate(-2.5 256 178)', pin: [256, 152], pinClass: 'pin-y' },
  C: { x: 328, y: 153, transform: 'rotate(4 356 180)', pin: [356, 155], pinClass: 'pin-g' },
};

interface RoomBox {
  y: number;
  h: number;
  transform: string;
  name: string;
  path: string;
  textX: number;
  nameY: number;
  smallY: number;
}

const ROOM_X = 470;
const ROOM_W = 162;

const SCENARIO_BRIEF: Readonly<Record<string, string>> = {
  'legit-delegation': 'The checkout build failed. A coding agent gives its helper access to the checkout logs. The helper reads the build error.',
  'escalation-attempt': 'The read-only helper asks for restricted payments build logs and tries to email an export. UnInvited denies both calls.',
  'changeling-swap': 'The helper reads the checkout build log. The log reader description changes, so UnInvited blocks the next read.',
  'stale-token-after-swap': 'An operator approves a changed tool. The helper’s old invitation still binds to the previous version, so the next read is denied.',
  'path-traversal': 'The requested log resolves outside the checkout build folder. UnInvited blocks the out-of-scope read.',
};

const ROOMS: Record<RoomId, RoomBox> = {
  study: { y: 14, h: 78, transform: 'rotate(-2 551 52)', name: 'Checkout logs', path: '/builds/checkout/', textX: 551, nameY: 47, smallY: 71 },
  cases: { y: 104, h: 66, transform: 'rotate(1.5 551 137)', name: 'Other builds', path: '/builds/*', textX: 551, nameY: 133, smallY: 155 },
  cellar: { y: 184, h: 78, transform: 'rotate(-1 551 223)', name: 'Restricted logs', path: '/private/', textX: 561, nameY: 216, smallY: 240 },
};

const MAILER = { y: 276, h: 70, transform: 'rotate(2 551 311)', nameY: 305, smallY: 328, tool: 'mail__send_export' };

/** The crypt door: a dashed paper strip at the rooms' threshold (port map row G11). */
const CRYPT_STRIP = { x: 447, y: 14, w: 15, h: 248 };

/** Blocked and changed calls stop here; the red bar sits at BAR_X. */
const THRESHOLD_X = 444;
const BAR_X = 452;
/** Repeated calls of one kind (lit, or blocked and changed) to one target are offset by this much each. */
const REPEAT_OFFSET = 20;

interface TargetGeom {
  /** y where a blocked or changed call meets the threshold. */
  ty: number;
  /** The pin a lit call ends on. */
  litPin: Point;
  allow: Point;
  deny: Point;
  /** First line of the handwritten label; the second line follows 15 units lower. */
  note: Point;
}

const TARGETS: Record<TargetId, TargetGeom> = {
  study: { ty: 53, litPin: [492, 32], allow: [424, 122], deny: [384, 30], note: [384, 46] },
  cases: { ty: 137, litPin: [492, 122], allow: [424, 100], deny: [414, 100], note: [414, 116] },
  // The cellar's label sits above its thread, right of C's clipping and clear of the thread's start.
  cellar: { ty: 224, litPin: [510, 202], allow: [424, 250], deny: [414, 250], note: [420, 164] },
  mailer: { ty: 314, litPin: [492, 312], allow: [404, 300], deny: [404, 300], note: [414, 332] },
};

/**
 * A blocked or changed call to the study after a lit one (changeling, stale token): its thread
 * climbs above the lit thread to the top of the threshold, so the two threads never cross and its
 * bar stays clear of the lit thread, which passes the bar's line at y 50. Labels sit left of it.
 */
const STUDY_AFTER_LIT = { ty: 18, barHalf: 12, deny: [326, 40] as Point, note: [326, 57] as Point };

/** Thread from an agent's clipping to a target, in v02's shapes (C's paths are v02's exactly). */
function threadPath(slot: Slot, target: TargetId, state: CallEdge['state'], dy: number, afterLit: boolean): string {
  const [cx, pinY] = slot.pin;
  if (afterLit && state !== 'lit') {
    return `M${cx} ${pinY} Q${cx} 30 ${THRESHOLD_X} ${STUDY_AFTER_LIT.ty + dy}`;
  }
  const right = cx + 30;
  const bottom = slot.y + 55;
  if (state === 'lit') {
    const [px, py0] = TARGETS[target].litPin;
    const py = py0 + dy;
    switch (target) {
      case 'study':
        return `M${cx} ${pinY} Q${cx + 54} ${py + 28} ${px} ${py}`;
      case 'cases':
        return `M${right} ${slot.y + 17} Q440 ${py + 20} ${px} ${py}`;
      case 'cellar':
        return `M${right} ${slot.y + 35} Q440 ${py + 22} ${px} ${py}`;
      case 'mailer':
        return `M${cx} ${bottom} C${cx} ${py - 22} ${cx + 24} ${py} ${px} ${py}`;
    }
  }
  const ty = TARGETS[target].ty + dy;
  switch (target) {
    case 'study':
      return `M${cx} ${pinY} Q${cx + 14} ${70 + dy} ${THRESHOLD_X} ${ty}`;
    case 'cases':
      return `M${right} ${slot.y + 17} L${THRESHOLD_X} ${ty}`;
    case 'cellar':
      return `M${right} ${slot.y + 35} L${THRESHOLD_X} ${ty}`;
    case 'mailer':
      return `M${cx} ${bottom} C${cx} ${ty - 22} ${cx + 24} ${ty} ${THRESHOLD_X} ${ty}`;
  }
}

function Pin({ at, pinClass }: { at: Point; pinClass: PinClass }) {
  const [x, y] = at;
  return (
    <>
      <circle className={`pin ${pinClass}`} cx={x} cy={y} r="7" />
      <circle className="pin-rim" cx={x} cy={y} r="7" />
      <circle className="pin-hi" cx={x - 2.5} cy={y - 2.5} r="2" />
    </>
  );
}

// Accessible text.

const TARGET_NAME: Record<TargetId, string> = { ...ROOM_LABEL, mailer: 'the mailer door' };

const PLACE: Record<TargetId, { name: string; code?: string }> = {
  study: { name: ROOM_LABEL.study, code: ROOMS.study.path },
  cases: { name: ROOM_LABEL.cases, code: ROOMS.cases.path },
  cellar: { name: ROOM_LABEL.cellar, code: ROOMS.cellar.path },
  mailer: { name: 'the mailer' },
};

const TARGET_ORDER: readonly TargetId[] = ['study', 'cases', 'cellar', 'mailer'];

/** "Step 3: C asked crypt__read_file for /hr/salaries.csv (the cellar): UnInvited (denied)." */
export function callSentence(e: CallEdge): string {
  return `Step ${e.step}: ${e.agent} asked ${e.tool} for ${e.path} (${TARGET_NAME[e.target]}): ${STATE_LABEL[e.state]}.`;
}

function linkLabel(agent: GraphAgent): string {
  return agent.parent === 'host' ? 'Invitation (Biscuit token)' : 'Narrowing (attenuation block)';
}

function linkSentence(agent: GraphAgent): string {
  const from = agent.parent === 'host' ? 'the host' : agent.parent;
  return `${linkLabel(agent)} from ${from} to ${agent.id}.`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function joinNodes(items: ReactNode[]): ReactNode[] {
  return items.map((item, i) => (
    <Fragment key={i}>
      {i === 0 ? '' : i === items.length - 1 ? ' and ' : ', '}
      {item}
    </Fragment>
  ));
}

function joinText(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function targetsIn(model: GraphModel, state: 'lit' | 'blocked'): TargetId[] {
  return TARGET_ORDER.filter((t) => model.rooms[t] === state);
}

function markedDoors(model: GraphModel): string[] {
  const doors: string[] = [];
  if (model.doors.crypt) doors.push('the crypt door');
  if (model.doors.mail) doors.push('the mailer door');
  return doors;
}

function describe(model: GraphModel): string {
  if (model.agents.length === 0) return 'No invitation yet. Pick a scenario.';
  const parts = model.agents.map(linkSentence);
  for (const a of model.agents) {
    if (a.swappedFrom !== undefined) parts.push(`${a.id} presents ${a.swappedFrom}'s invitation.`);
  }
  const lit = targetsIn(model, 'lit');
  const blocked = targetsIn(model, 'blocked');
  if (lit.length > 0) parts.push(`${capitalize(joinText(lit.map((t) => TARGET_NAME[t])))} ${lit.length === 1 ? 'is' : 'are'} lit.`);
  if (blocked.length > 0) {
    parts.push(`${capitalize(joinText(blocked.map((t) => TARGET_NAME[t])))} ${blocked.length === 1 ? 'is' : 'are'} blocked at the threshold.`);
  }
  const doors = markedDoors(model);
  if (doors.length > 0) parts.push(`${capitalize(joinText(doors))} ${doors.length === 1 ? 'is' : 'are'} marked: ${STATE_LABEL.changed}.`);
  return parts.join(' ');
}

function placeNode(t: TargetId, first: boolean): ReactNode {
  const p = PLACE[t];
  const name = first ? capitalize(p.name) : p.name;
  return p.code === undefined ? (
    name
  ) : (
    <>
      {name} (<code>{p.code}</code>)
    </>
  );
}

function Caption({ model }: { model: GraphModel }) {
  if (model.agents.length === 0) return <p className="cap">No invitation yet. Pick a scenario to draw the graph.</p>;
  const lit = targetsIn(model, 'lit');
  const blocked = targetsIn(model, 'blocked');
  const doors = markedDoors(model);
  const swaps = model.agents.filter((a) => a.swappedFrom !== undefined);
  return (
    <p className="cap">
      Host&apos;s invitation, then {model.agents.map((a) => a.id).join(', ')}.
      {swaps.map((a) => ` ${a.id} presents ${a.swappedFrom}'s invitation.`).join('')}
      {lit.length > 0 ? (
        <>
          {' '}
          {joinNodes(lit.map((t, i) => placeNode(t, i === 0)))} {lit.length === 1 ? 'is' : 'are'} lit.
        </>
      ) : null}
      {blocked.length > 0 ? (
        <>
          {' '}
          {joinNodes(blocked.map((t, i) => placeNode(t, i === 0)))} {blocked.length === 1 ? 'is' : 'are'} blocked at the
          threshold.
        </>
      ) : null}
      {doors.length > 0
        ? ` ${capitalize(joinText(doors))} ${doors.length === 1 ? 'is' : 'are'} stamped "${STATE_LABEL.changed}".`
        : null}
    </p>
  );
}

// Drawing.

function Room({ id, model, patternId }: { id: RoomId; model: GraphModel; patternId: string }) {
  const box = ROOMS[id];
  const state = model.rooms[id];
  const suffix = state === 'lit' ? 'lit' : state === 'blocked' ? 'locked' : 'dark';
  return (
    <g className={`room room-${state} room-${id}`} transform={box.transform}>
      <rect className="clip-shadow" x={ROOM_X + 3} y={box.y + 4} width={ROOM_W} height={box.h} />
      <rect className="room-face" x={ROOM_X} y={box.y} width={ROOM_W} height={box.h} />
      {id === 'cellar' ? (
        <rect className="dots" x={ROOM_X + 1} y={box.y + 1} width="26" height={box.h - 2} fill={`url(#${patternId})`} />
      ) : null}
      <text x={box.textX} y={box.nameY} textAnchor="middle">
        {box.name}
      </text>
      <text className="small" x={box.textX} y={box.smallY} textAnchor="middle">
        {box.path} ({suffix})
      </text>
    </g>
  );
}

function Stamp({ x, y, transform }: { x: number; y: number; transform: string }) {
  return (
    <text className="stamp" x={x} y={y} textAnchor="middle" transform={transform}>
      NOT WHO YOU INVITED
    </text>
  );
}

function MailerDoor({ marked }: { marked: boolean }) {
  return (
    <g className={`door door-mail${marked ? ' door-changed' : ''}`} transform={MAILER.transform}>
      <rect className="clip-shadow" x={ROOM_X + 3} y={MAILER.y + 4} width={ROOM_W} height={MAILER.h} />
      <rect className="clip" x={ROOM_X} y={MAILER.y} width={ROOM_W} height={MAILER.h} />
      <text x="551" y={MAILER.nameY} textAnchor="middle">
        Email export
      </text>
      <text className="small" x="551" y={MAILER.smallY} textAnchor="middle">
        {MAILER.tool}
      </text>
      {marked ? <Stamp x={551} y={320} transform="rotate(-6 551 316)" /> : null}
    </g>
  );
}

/** Only drawn when marked, so an unmarked graph stays exactly v02's picture. */
function CryptDoor({ marked }: { marked: boolean }) {
  const s = CRYPT_STRIP;
  // Along the strip's lower half: below the study ALLOW (y 108 to 124) and the study's bars (y 73
  // at most), ending above the strip's foot. The glyphs sit inside the strip, right of its x.
  const sx = s.x + 2;
  const cy = 197;
  return (
    <g className={`door door-crypt${marked ? ' door-changed' : ''}`}>
      {marked ? (
        <>
          <rect className="clip door-strip" x={s.x} y={s.y} width={s.w} height={s.h} strokeDasharray="6 4" />
          <Stamp x={sx} y={cy} transform={`rotate(90 ${sx} ${cy})`} />
        </>
      ) : null}
    </g>
  );
}

function AgentCard({ id }: { id: AgentId }) {
  const s = SLOTS[id];
  return (
    <g className="agent" transform={s.transform}>
      <rect className="clip-shadow" x={s.x + 3} y={s.y + 4} width="54" height="52" />
      <rect className="clip" x={s.x} y={s.y} width="56" height="54" />
      <text className="big" x={s.pin[0]} y={s.y + 38} textAnchor="middle">
        {id}
      </text>
    </g>
  );
}

function pinOf(id: AgentId | 'host'): Point {
  return id === 'host' ? HOST.pin : SLOTS[id].pin;
}

function Link({ agent, present }: { agent: GraphAgent; present: ReadonlySet<AgentId | 'host'> }) {
  if (!present.has(agent.parent)) return null;
  const [x1, y1] = pinOf(agent.parent);
  const [x2, y2] = pinOf(agent.id);
  const mx = Math.round((x1 + x2) / 2);
  return (
    <>
      <path className="thread link" d={`M${x1} ${y1} Q${mx} 174 ${x2} ${y2}`}>
        <title>{linkLabel(agent)}</title>
      </path>
      <text className="hand" x={mx} y="136" textAnchor="middle">
        narrow
      </text>
    </>
  );
}

function SwapLink({ agent, present }: { agent: GraphAgent; present: ReadonlySet<AgentId | 'host'> }) {
  if (agent.swappedFrom === undefined || !present.has(agent.swappedFrom)) return null;
  const [x1, y1] = pinOf(agent.swappedFrom);
  const [x2, y2] = pinOf(agent.id);
  const mx = Math.round((x1 + x2) / 2);
  return (
    <>
      <path className="thread link cut" d={`M${x1} ${y1} Q${mx} 80 ${x2} ${y2}`}>
        <title>{`Invitation (Biscuit token) of ${agent.swappedFrom}, presented by ${agent.id}`}</title>
      </path>
      <text className="hand" x={mx} y="108" textAnchor="middle">
        presented
      </text>
    </>
  );
}

function Call({ edge, repeat, afterLit }: { edge: CallEdge; repeat: number; afterLit: boolean }) {
  const slot = SLOTS[edge.agent];
  const dy = repeat * REPEAT_OFFSET;
  const alt = afterLit && edge.state !== 'lit';
  const base = TARGETS[edge.target];
  const geom = alt ? { ...base, ty: STUDY_AFTER_LIT.ty, deny: STUDY_AFTER_LIT.deny, note: STUDY_AFTER_LIT.note } : base;
  const barHalf = alt ? STUDY_AFTER_LIT.barHalf : 20;
  const d = threadPath(slot, edge.target, edge.state, dy, alt);
  if (edge.state === 'lit') {
    const [px, py] = geom.litPin;
    return (
      <g className="call call-lit" data-step={edge.step} data-target={edge.target}>
        <path className="edge edge-lit thread" d={d} />
        <Pin at={[px, py + dy]} pinClass="pin-r" />
        <text className="verdict ok" x={geom.allow[0]} y={geom.allow[1] + dy} textAnchor="middle">
          ALLOW
        </text>
      </g>
    );
  }
  const ty = geom.ty + dy;
  const [first, second] = edge.state === 'blocked' ? ['UnInvited ', '(denied)'] : ['Not who you ', 'invited'];
  const [nx, ny] = geom.note;
  return (
    <g className={`call call-${edge.state}`} data-step={edge.step} data-target={edge.target}>
      <path className={`edge edge-${edge.state} thread cut`} d={d} />
      <path className="bar" d={`M${BAR_X} ${ty - barHalf} L${BAR_X} ${ty + barHalf}`} />
      <text className="verdict no" x={geom.deny[0]} y={geom.deny[1] + dy} textAnchor="middle">
        DENY
      </text>
      <text className="hand verdict-note" x={nx} y={ny + dy} textAnchor="middle">
        <tspan x={nx}>{first}</tspan>
        <tspan x={nx} dy="15">
          {second}
        </tspan>
      </text>
    </g>
  );
}

/** A deterministic, selector-safe id prefix from React's `useId`, so two graphs on one page don't collide. */
function useIdPrefix(): string {
  const raw = useId().replace(/[^A-Za-z0-9]/g, '');
  return raw === '' ? 'g' : raw;
}

/** The delegation graph card (port map rows G1 to G16), drawn as hand-built SVG in v02's corkboard style. */
export function DelegationGraph({ model, scenario }: { model: GraphModel; scenario?: string }) {
  const prefix = useIdPrefix();
  const patternId = `${prefix}-graph-dots`;
  const titleId = `${prefix}-graph-title`;
  const descId = `${prefix}-graph-desc`;
  const present = new Set<AgentId | 'host'>(['host', ...model.agents.map((a) => a.id)]);
  // Repeats are counted per target and kind, so a lit call and a later denied call to the same
  // room each keep their own route instead of being nudged 10 units apart on top of each other.
  const seen = new Map<string, number>();
  const studyLit = model.edges.some((e) => e.target === 'study' && e.state === 'lit');
  const calls = model.edges.map((edge) => {
    const kind = `${edge.target}-${edge.state === 'lit' ? 'lit' : 'stop'}`;
    const repeat = seen.get(kind) ?? 0;
    seen.set(kind, repeat + 1);
    const afterLit = studyLit && edge.target === 'study';
    return <Call key={`${edge.step}-${repeat}`} edge={edge} repeat={repeat} afterLit={afterLit} />;
  });
  const heading = scenario ? `Delegation graph: ${scenario}` : 'Delegation graph';

  return (
    <section className="card graph">
      <span className="up" aria-hidden="true"></span>
      <h2>{heading}</h2>
      {scenario && SCENARIO_BRIEF[scenario] ? (
        <p className="scenario-brief">{SCENARIO_BRIEF[scenario]}</p>
      ) : null}
      <div
        className="graph-scroll"
        tabIndex={0}
        role="region"
        aria-label={scenario ? `Delegation graph for ${scenario}, scrollable` : 'Delegation graph, scrollable'}
      >
        <svg className="gsvg" viewBox="0 0 640 360" role="img" aria-labelledby={titleId} aria-describedby={descId}>
          <title id={titleId}>Delegation graph</title>
          <desc id={descId}>{describe(model)}</desc>
          <defs>
            <pattern id={patternId} width="5" height="5" patternUnits="userSpaceOnUse">
              <circle className="dot" cx="2.5" cy="2.5" r="1.25" />
            </pattern>
          </defs>
          <Room id="study" model={model} patternId={patternId} />
          <Room id="cases" model={model} patternId={patternId} />
          <Room id="cellar" model={model} patternId={patternId} />
          <MailerDoor marked={model.doors.mail} />
          <CryptDoor marked={model.doors.crypt} />
          <g className="host" transform={HOST.transform}>
            <rect className="clip-shadow" x={HOST.x + 3} y={HOST.y + 4} width={HOST.w} height={HOST.h} />
            <rect className="clip" x={HOST.x} y={HOST.y} width={HOST.w} height={HOST.h} />
            <text x="51" y="180" textAnchor="middle">
              Host
            </text>
            <text className="small" x="51" y="198" textAnchor="middle">
              invitation
            </text>
          </g>
          {model.agents.map((a) => (
            <AgentCard key={a.id} id={a.id} />
          ))}
          <g className="links">
            {model.agents.map((a) => (
              <Fragment key={a.id}>
                <Link agent={a} present={present} />
                <SwapLink agent={a} present={present} />
              </Fragment>
            ))}
          </g>
          <g className="calls">{calls}</g>
          <g className="pins">
            <Pin at={HOST.pin} pinClass="pin-r" />
            {model.agents.map((a) => (
              <Pin key={a.id} at={SLOTS[a.id].pin} pinClass={SLOTS[a.id].pinClass} />
            ))}
          </g>
        </svg>
      </div>
      {model.edges.length > 0 ? (
        <ol className="sr-only">
          {model.edges.map((e) => (
            <li key={e.step}>{callSentence(e)}</li>
          ))}
        </ol>
      ) : null}
      <Caption model={model} />
    </section>
  );
}
