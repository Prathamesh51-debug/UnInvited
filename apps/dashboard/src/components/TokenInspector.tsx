import { Fragment } from 'react';
import type { BlockView, TraceStep } from '@uninvited/scenarios/trace';
import { blockFacts, inspectAgents, type FactRow, type InspectedAgent } from '../model/inspect';

function Codes({ codes }: { codes: string[] }) {
  return (
    <>
      {codes.map((c, i) => (
        <Fragment key={`${i}-${c}`}>
          {i > 0 ? ', ' : ''}
          <code>{c}</code>
        </Fragment>
      ))}
    </>
  );
}

function Fact({ row }: { row: FactRow }) {
  if (row.values.length === 0) {
    // v02 reads "Expires in 1 hour"; every other row reads "Label: value".
    const sep = row.key === 'expires' && row.text !== 'unchanged' ? ' ' : ': ';
    return (
      <li>
        {row.label}
        {sep}
        {row.text}
      </li>
    );
  }
  return (
    <li>
      {row.label}:{' '}
      {row.values.map((v, i) => (
        <Fragment key={`${i}-${v.code}`}>
          {i > 0 ? ', ' : ''}
          <code>{v.code}</code>
          {v.room !== undefined ? ` (${v.room})` : ''}
        </Fragment>
      ))}
    </li>
  );
}

function Block({ block }: { block: BlockView }) {
  return (
    <li className="inspector-block">
      <h4>
        <span className="seal">{block.index}</span> Block {block.index}:{' '}
        {block.kind === 'invitation' ? (
          "Invitation (Biscuit token), the host's invitation (root token)"
        ) : (
          <>
            Narrowing (attenuation block)
            {block.delegatedTo !== undefined ? (
              <>
                , delegated to <code>{block.delegatedTo}</code>
              </>
            ) : null}
          </>
        )}
      </h4>
      <ul>
        {blockFacts(block).map((row) => (
          <Fact key={row.key} row={row} />
        ))}
      </ul>
    </li>
  );
}

function Agent({ entry, open }: { entry: InspectedAgent; open: boolean }) {
  return (
    <details className="inspector-agent" open={open}>
      <summary className="disclose">
        <h3>
          Invitation (Biscuit token) for {entry.agent}, {entry.blocks} {entry.blocks === 1 ? 'block' : 'blocks'}
        </h3>
      </summary>
      {entry.perBlock !== undefined ? (
        <ol className="blocks">
          {entry.perBlock.map((b) => (
            <Block key={b.index} block={b} />
          ))}
        </ol>
      ) : (
        <p className="inspector-fallback">
          Narrowing (attenuation block) labels:{' '}
          {entry.delegatedTo.length === 0 ? 'none' : <Codes codes={entry.delegatedTo} />}
        </p>
      )}
    </details>
  );
}

/** The token inspector card (port map rows I1 to I6). Shows block facts only, never token text. */
export function TokenInspector({ steps, embedded = false }: { steps: readonly TraceStep[]; embedded?: boolean }) {
  const agents = inspectAgents(steps);
  const Panel = embedded ? 'div' : 'section';
  return (
    <Panel className={embedded ? undefined : "card inspector"}>
      {!embedded && <span className="up" aria-hidden="true"></span>}
      {embedded ? <h3>Token inspector</h3> : <h2>Token inspector</h2>}
      {agents.map((entry, i) => (
        <Agent key={entry.agent} entry={entry} open={i === agents.length - 1} />
      ))}
      <p className="cap">No token text is shown.</p>
    </Panel>
  );
}
