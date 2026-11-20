export interface LauncherProps {
  scenarios: { name: string; title: string }[];
  disabled: boolean;
  onRun: (name: string) => void;
}

export function Launcher({ scenarios, disabled, onRun }: LauncherProps) {
  return (
    <div className="launcher">
      {scenarios.map((s) => (
        <button key={s.name} type="button" disabled={disabled} onClick={() => onRun(s.name)}>
          {s.title}
        </button>
      ))}
    </div>
  );
}
