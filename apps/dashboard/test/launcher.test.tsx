import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Launcher } from '../src/components/Launcher';

afterEach(cleanup);

const scenarios = [
  { name: 'legit-delegation', title: 'Legit delegation' },
  { name: 'escalation-attempt', title: 'Escalation attempt' },
  { name: 'changeling-swap', title: 'Changeling swap' },
];

describe('Launcher', () => {
  it('uses the port-map class names and a labelled group', () => {
    const { container } = render(<Launcher scenarios={scenarios} disabled={false} onRun={() => undefined} />);
    expect(container.querySelector('section.card.launcher > h2')?.textContent).toBe('Launcher');
    const group = screen.getByRole('group', { name: 'Scenarios' });
    expect(group.classList.contains('btns')).toBe(true);
    expect(group.querySelectorAll('button')).toHaveLength(3);
    expect(container.querySelector('.on')).toBeNull();
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('marks only the current scenario with on, and buttons keep their titles as names', () => {
    const { container } = render(
      <Launcher scenarios={scenarios} disabled={false} current="escalation-attempt" onRun={() => undefined} />,
    );
    const on = container.querySelectorAll('button.on');
    expect(on).toHaveLength(1);
    expect(on[0]).toBe(screen.getByRole('button', { name: 'Escalation attempt' }));
  });

  it('runs a scenario on click and disables the buttons during a run', () => {
    const ran: string[] = [];
    const { rerender } = render(<Launcher scenarios={scenarios} disabled={false} onRun={(n) => ran.push(n)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Changeling swap' }));
    expect(ran).toEqual(['changeling-swap']);
    rerender(<Launcher scenarios={scenarios} disabled onRun={(n) => ran.push(n)} />);
    expect((screen.getByRole('button', { name: 'Changeling swap' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders children after the button group', () => {
    const { container } = render(
      <Launcher scenarios={scenarios} disabled={false} onRun={() => undefined}>
        <div className="toolbar">
          <button type="button">Reset</button>
        </div>
      </Launcher>,
    );
    const section = container.querySelector('section.card.launcher');
    expect(section?.lastElementChild?.className).toBe('toolbar');
    expect(section?.querySelector('.btns .toolbar')).toBeNull();
  });
});
