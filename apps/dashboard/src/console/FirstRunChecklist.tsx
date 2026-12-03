import { useEffect, useState } from 'react';
import type { ConsoleApi } from './consoleApi';

/** Minimal storage surface. The progress flags hold no secrets: two booleans per workspace id. */
export type ChecklistStorage = Pick<Storage, 'getItem' | 'setItem'>;

interface Flags {
  dismissed: boolean;
  copied: boolean;
}

const KEY_PREFIX = 'uninvited.console.firstrun.v1.';

function defaultStorage(): ChecklistStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readFlags(storage: ChecklistStorage | null, id: string): Flags {
  const none: Flags = { dismissed: false, copied: false };
  if (storage === null) return none;
  try {
    const raw = storage.getItem(KEY_PREFIX + id);
    if (raw === null) return none;
    const parsed = JSON.parse(raw) as { dismissed?: unknown; copied?: unknown };
    return { dismissed: parsed.dismissed === true, copied: parsed.copied === true };
  } catch {
    return none;
  }
}

function writeFlags(storage: ChecklistStorage | null, id: string, flags: Flags): void {
  if (storage === null) return;
  try {
    storage.setItem(KEY_PREFIX + id, JSON.stringify(flags));
  } catch {
    // storage full or blocked: the checklist still works for this page load
  }
}

interface Progress {
  server: boolean;
  approved: boolean;
  mapped: boolean;
  invited: boolean;
}

/** Reads the real state. Any failed call leaves the steps it feeds incomplete. */
async function readProgress(api: ConsoleApi): Promise<Progress> {
  const progress: Progress = { server: false, approved: false, mapped: false, invited: false };
  try {
    const servers = await api.listServers();
    progress.server = servers.length > 0;
    if (servers.length > 0) {
      const perServer = await Promise.all(
        servers.map(async (s) => {
          try {
            const [tools, maps] = await Promise.all([api.listTools(s.alias), api.listResourceMappings(s.alias)]);
            return {
              approved: s.status !== 'identity_changed' && tools.length > 0 && tools.every((t) => t.state === 'approved'),
              mapped: maps.length > 0,
            };
          } catch {
            return { approved: false, mapped: false };
          }
        }),
      );
      progress.approved = perServer.every((p) => p.approved);
      progress.mapped = perServer.some((p) => p.mapped);
    }
  } catch {
    // leave the server steps incomplete
  }
  try {
    progress.invited = (await api.listInvitations()).length > 0;
  } catch {
    // leave incomplete
  }
  return progress;
}

/**
 * The first-run checklist. Progress comes from the API on mount and whenever `refreshKey`
 * changes. Dismissal and the "copied" step are remembered per workspace in localStorage.
 */
export function FirstRunChecklist({
  api,
  hosted,
  refreshKey,
  copySignal,
  storage = defaultStorage(),
}: {
  api: ConsoleApi;
  hosted: boolean;
  /** Changes when the operator moves between views, so progress is read again. */
  refreshKey: string;
  /** Increases each time the operator copies a Kiro entry. */
  copySignal: number;
  storage?: ChecklistStorage | null;
}) {
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [flags, setFlags] = useState<Flags>({ dismissed: false, copied: false });
  const [progress, setProgress] = useState<Progress | null>(null);

  useEffect(() => {
    let live = true;
    api.info().then(
      (info) => {
        if (!live) return;
        setFlags(readFlags(storage, info.id));
        setWorkspaceId(info.id);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, storage]);

  useEffect(() => {
    if (workspaceId === null) return undefined;
    let live = true;
    void readProgress(api).then((p) => live && setProgress(p));
    return () => {
      live = false;
    };
  }, [api, workspaceId, refreshKey]);

  useEffect(() => {
    if (copySignal === 0 || workspaceId === null) return;
    setFlags((cur) => {
      if (cur.copied) return cur;
      const next = { ...cur, copied: true };
      writeFlags(storage, workspaceId, next);
      return next;
    });
  }, [copySignal, workspaceId, storage]);

  if (workspaceId === null || progress === null) {
    return hosted ? (
      <ol>
        <li>Add your MCP server below.</li>
        <li>Choose which tools your agent may use under More → Tools.</li>
        <li>Create an invitation under More → Invitations, then open Gateway to connect your agent.</li>
      </ol>
    ) : null;
  }

  const steps = [
    { id: 'server', done: progress.server, text: hosted ? 'Add your MCP server' : 'Add a server (Servers tab)' },
    { id: 'approved', done: progress.approved, text: hosted ? 'Approve the server’s tools (More → Tools)' : 'Approve its identity and tools (Tools tab)' },
    { id: 'mapped', done: progress.mapped, text: 'Map a resource argument to at least one tool (Tools tab)' },
    { id: 'invited', done: progress.invited, text: hosted ? 'Create an invitation (More → Invitations)' : 'Create an invitation (Invitations tab)' },
    { id: 'copied', done: flags.copied, text: `Copy the Kiro entry (${hosted ? 'Gateway' : 'Connect'} tab)` },
  ];
  if (!hosted && steps.every((s) => s.done)) return null;
  const next = steps.find((s) => !s.done)?.id;

  const setDismissed = (dismissed: boolean) => {
    const nextFlags = { ...flags, dismissed };
    writeFlags(storage, workspaceId, nextFlags);
    setFlags(nextFlags);
  };

  if (!hosted && flags.dismissed) {
    return (
      <button type="button" className="plain-btn" onClick={() => setDismissed(false)}>
        Show setup guide
      </button>
    );
  }


  return (
    <section className="card checklist" aria-labelledby="firstrun-h">
      <h2 id="firstrun-h">Getting started</h2>
      <ol className="checklist-steps">
        {steps.map((s) => (
          <li key={s.id} className={s.done ? 'step done' : 'step'} {...(s.id === next ? { 'aria-current': 'step' as const } : {})}>
            <span aria-hidden="true">{s.done ? '✓ ' : '○ '}</span>
            {s.text}
            <span className="sr-only">{s.done ? ' (done)' : ' (to do)'}</span>
          </li>
        ))}
      </ol>
      {!hosted && (
        <div className="form-actions">
          <button type="button" className="plain-btn" onClick={() => setDismissed(true)}>
            Dismiss checklist
          </button>
        </div>
      )}
    </section>
  );
}
