import type { ReactNode } from 'react';

export interface LauncherProps {
  scenarios: { name: string; title: string }[];
  disabled: boolean;
  onRun: (name: string) => void;
  /** The scenario named by the latest `run_started` event; its button gets the `on` ring. */
  current?: string;
  /** Rendered after the buttons (the toolbar and notice from `App`). */
  children?: ReactNode;
}

export function Launcher({ scenarios, disabled, onRun, current, children }: LauncherProps) {
  return (
    <section className="card launcher">
      <h2>Launcher</h2>
      <div className="btns" role="group" aria-label="Scenarios">
        {scenarios.map((s) => (
          <button
            key={s.name}
            type="button"
            className={s.name === current ? 'on' : undefined}
            disabled={disabled}
            onClick={() => onRun(s.name)}
          >
            {s.title}
          </button>
        ))}
      </div>
      {children}
    </section>
  );
}
