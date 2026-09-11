export function ExportMenu({ busy, onExport }) {
  return (
    <div className="dropdown">
      <button className="btn btn-outline-secondary dropdown-toggle" type="button" data-bs-toggle="dropdown" aria-expanded="false" disabled={busy}>{busy ? 'Exporting…' : 'Export'}</button>
      <ul className="dropdown-menu dropdown-menu-end">
        {[['pptx', 'PowerPoint', 'Preserves the slide appearance'], ['pptx-native', 'Editable PowerPoint', 'Editable text and shapes; appearance may vary'], ['pdf', 'PDF', 'Ready to read and share']].map(([format, title, description]) => (
          <li key={format}><button className="dropdown-item py-2" type="button" onClick={() => onExport(format)}><span className="d-block fw-semibold">{title}</span><span className="d-block small text-body-secondary text-wrap">{description}</span></button></li>
        ))}
      </ul>
    </div>
  );
}
