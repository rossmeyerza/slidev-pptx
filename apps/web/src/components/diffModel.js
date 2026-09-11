import { parseDiff, tokenize, markEdits } from 'react-diff-view';
import { refractor } from 'refractor/core';
import markup from 'refractor/markup';
import css from 'refractor/css';
refractor.register(markup);
refractor.register(css);

// react-diff-view expects the token children, not Refractor 5's root node.
const highlighter = { highlight: (text, language) => refractor.highlight(text, language).children };

export function diffModel(lines, path = '') {
  const patch = `diff --git a/file b/file\n--- a/file\n+++ b/file\n${lines.join('\n')}\n`;
  const hunks = parseDiff(patch, { nearbySequences: 'zip' })[0]?.hunks || [];
  const language = /\.html?$/i.test(path) ? 'markup' : /\.css$/i.test(path) ? 'css' : null;
  const tokens = tokenize(hunks, {
    highlight: Boolean(language), language, refractor: highlighter,
    enhancers: [markEdits(hunks, { type: 'line' })],
  });
  return { hunks, tokens };
}
