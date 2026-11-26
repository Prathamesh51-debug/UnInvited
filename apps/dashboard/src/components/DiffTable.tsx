export interface DiffRow {
  field: string;
  before: string;
  after: string;
}

/**
 * The newspaper diff table (port map rows D1 to D4), shared by the demo DiffPanel and the console
 * Tools view. Values may come from hostile upstream servers, so each one is a React text child.
 */
export function DiffTable({ rows }: { rows: DiffRow[] }) {
  return (
    <table className="diff-table">
      <thead>
        <tr>
          <th>Field</th>
          <th>Invited version</th>
          <th>Current version</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((d, i) => (
          <tr key={`${d.field}-${i}`}>
            <td>
              <code>{d.field}</code>
            </td>
            <td className="old">{d.before}</td>
            <td className="new">{d.after}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
