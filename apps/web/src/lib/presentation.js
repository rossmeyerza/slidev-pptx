export function formatDate(value) {
  if (!value) return 'No updates yet';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function dashboardStats(decks, scaffolds) {
  const statuses = decks.reduce((counts, deck) => {
    counts[deck.status] = (counts[deck.status] ?? 0) + 1;
    return counts;
  }, {});
  const shareLinks = decks.flatMap((deck) => deck.shares ?? []);
  const pptxStatuses = decks.map((deck) => String(deck.pptx?.status ?? '').toLowerCase());
  return {
    totalDecks: decks.length,
    draftDecks: statuses.draft ?? 0,
    publishedDecks: statuses.published ?? 0,
    shareLinks: shareLinks.length,
    editLinks: shareLinks.filter((share) => share.permission === 'edit').length,
    passwordLinks: shareLinks.filter((share) => share.hasPassword).length,
    lockedDecks: decks.filter((deck) => deck.activeEditorUserId).length,
    exportingDecks: pptxStatuses.filter((status) => status === 'queued' || status === 'running').length,
    failedExports: pptxStatuses.filter((status) => status === 'failed').length,
    activeTemplates: scaffolds.filter((scaffold) => scaffold.isActive !== false).length,
    adminTemplates: scaffolds.filter((scaffold) => scaffold.minRole === 'admin').length,
    defaultTemplate: scaffolds.find((scaffold) => scaffold.isDefault)?.name ?? '',
  };
}

export function formatStreamStatus(value) {
  if (!value) return 'working';
  return value.replaceAll('_', ' ');
}

export function formatToolValue(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function formatExportStatus(value) {
  if (!value || value === 'not_exported') return 'Not exported';
  return String(value).replaceAll('_', ' ');
}

export function exportStatusClass(value) {
  const status = String(value ?? '').toLowerCase();
  if (status === 'succeeded') return 'text-bg-success';
  if (status === 'failed') return 'text-bg-danger';
  if (status === 'queued' || status === 'running') return 'text-bg-warning';
  return 'text-bg-secondary';
}

export function formatPreviewStatus(value) {
  if (value === 'custom') return 'Custom runtime';
  if (value === 'starting') return 'Preparing preview';
  if (value === 'fallback') return 'Draft fallback';
  return 'Draft build';
}

export function previewStatusClass(value) {
  if (value === 'custom') return 'text-bg-success';
  if (value === 'starting') return 'text-bg-warning';
  if (value === 'fallback') return 'text-bg-danger';
  return 'text-bg-secondary';
}

export function deckStatusDot(deck) {
  const exporting = ['queued', 'running'].includes(String(deck.pptx?.status ?? '').toLowerCase());
  if (exporting) return 'is-busy';
  return deck.status === 'published' ? 'is-published' : 'is-draft';
}
