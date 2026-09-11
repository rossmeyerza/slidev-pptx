export function CenteredPanel({ title, subtitle, children = null, tone = 'secondary' }) {
  return (
    <section className="auth-shell" data-bs-theme="light">
      <div className="card auth-card shadow">
        <div className="card-body p-4">
        <h1 className="h4 mb-2">{title}</h1>
        <p className={`text-${tone === 'danger' ? 'danger' : 'body-secondary'} mb-4`}>{subtitle}</p>
        {children}
        </div>
      </div>
    </section>
  );
}

export function ToastHost({ toast, onClose }) {
  if (!toast) return null;
  const toneClass = toast.tone === 'success'
    ? 'text-bg-success'
    : toast.tone === 'warning'
      ? 'text-bg-warning'
      : toast.tone === 'danger'
        ? 'text-bg-danger'
        : 'text-bg-primary';

  return (
    <div className="toast-container position-fixed top-0 end-0 p-3">
      <div className={`toast show ${toneClass}`} role="status" aria-live="polite" aria-atomic="true">
        <div className="toast-header">
          <strong className="me-auto">{toast.title}</strong>
          <button type="button" className="btn-close" aria-label="Close" onClick={onClose}></button>
        </div>
        <div className="toast-body text-break">{toast.message}</div>
      </div>
    </div>
  );
}
