import { useEffect, useState } from 'react';
import { Icon } from './Icon.jsx';

function LayoutPreview({ layout, templateName }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [layout.thumbnailUrl]);

  return (
    <div className="ratio ratio-16x9 bg-body-tertiary border-bottom overflow-hidden">
      {!failed && layout.thumbnailUrl
        ? <img className="w-100 h-100 object-fit-cover" src={layout.thumbnailUrl} alt={`${templateName}: ${layout.title} layout`} loading="lazy" decoding="async" onError={() => setFailed(true)} />
        : <span className="d-flex align-items-center justify-content-center text-body-secondary"><Icon name="presentation" size={36} /></span>}
    </div>
  );
}

export function TemplateLayoutGallery({ layouts = [], templateName = 'Template', columns = 'row-cols-1 row-cols-md-2 row-cols-xl-3' }) {
  if (!layouts.length) return <p className="text-body-secondary mb-0">No sample layouts are available for this template.</p>;

  return (
    <div className={`row ${columns} g-3`}>
      {layouts.map((layout) => (
        <div className="col" key={layout.number}>
          <figure className="card h-100 overflow-hidden mb-0">
            <LayoutPreview layout={layout} templateName={templateName} />
            <figcaption className="card-body d-flex align-items-center gap-2 py-3">
              <span className="badge text-bg-light">{String(layout.number).padStart(2, '0')}</span>
              <strong className="small">{layout.title}</strong>
            </figcaption>
          </figure>
        </div>
      ))}
    </div>
  );
}
