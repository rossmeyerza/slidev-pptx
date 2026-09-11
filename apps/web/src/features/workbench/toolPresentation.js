export function readableToolValue(value) {
  if (typeof value === 'string') {
    try { return readableToolValue(JSON.parse(value)); } catch { return value; }
  }
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(readableToolValue).join('\n');
  if (typeof value === 'object') {
    if (Array.isArray(value.content)) return value.content.map(block => block.type === 'text' ? readableToolValue(block.text) : `[${block.type || 'attachment'}]`).join('\n');
    return Object.entries(value).map(([key, item]) => `${key}: ${readableToolValue(item)}`).join('\n');
  }
  return String(value);
}

export function toolPresentation(tool) {
  const path = tool.input?.path || tool.output?.details?.path;
  const actions = { read_file: 'Read', write_file: 'Write', edit_file: 'Edit' };
  const action = actions[tool.name];
  return {
    title: action && path ? `${action} ${path}` : tool.name.replaceAll('_', ' '),
    path, action,
    diff: tool.status === 'complete' ? tool.output?.details?.diff : null,
    result: readableToolValue(tool.output),
  };
}
