import { useMemo } from 'react';
import CodeMirror, { EditorView } from '@uiw/react-codemirror';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { useCodeTheme } from './useCodeTheme.js';

export default function CodeEditor({ path, value, onChange, readOnly = false }) {
  const theme = useCodeTheme();
  const extensions = useMemo(() => [
    ...(/\.html?$/i.test(path) ? [html()] : /\.css$/i.test(path) ? [css()] : /\.json$/i.test(path) ? [json()] : []),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': 'File content' }),
  ], [path]);
  return <CodeMirror key={path} value={value} onChange={onChange} theme={theme}
    extensions={extensions} height="60vh" readOnly={readOnly} editable={!readOnly}
    indentWithTab={false} className="border rounded overflow-hidden" />;
}
