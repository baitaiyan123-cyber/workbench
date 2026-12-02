type TablePartProps = {
  columns: string[];
  rows: Array<Array<string | number | null>>;
};

export function TablePart({ columns, rows }: TablePartProps) {
  return (
    <div className="part-table-scroll">
      <table className="part-table">
        <thead>
          <tr>
            {(columns ?? []).map((column, index) => (
              <th key={index}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(rows ?? []).map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex}>{cell === null || cell === undefined ? "—" : cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
