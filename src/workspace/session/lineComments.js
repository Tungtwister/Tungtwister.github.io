/*
 * Interviewer line comments, shown as highlighted lines in the candidate's
 * editor. The comment text comes from another person, so it's escaped to
 * plain text before Monaco renders the hover (no links, images or HTML).
 */

const escapeMarkdown = (s) => s.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, "\\$&");

/** Replace `prevIds` decorations on `model` with one per comment; returns the new ids. */
export function applyLineComments(monaco, model, comments, prevIds = []) {
  if (!monaco || !model || model.isDisposed()) return [];
  const lineCount = model.getLineCount();
  const byLine = new Map();
  for (const c of comments) {
    if (c.line > lineCount) continue;
    byLine.set(c.line, [...(byLine.get(c.line) || []), c]);
  }
  const decorations = [...byLine.entries()].map(([line, list]) => ({
    range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)),
    options: {
      isWholeLine: true,
      className: "ws-comment-line",
      linesDecorationsClassName: "ws-comment-gutter",
      overviewRuler: { color: "#d7ba7d", position: monaco.editor.OverviewRulerLane.Right },
      hoverMessage: list.map((c) => ({ value: `**${escapeMarkdown(c.name)}:** ${escapeMarkdown(c.text)}` })),
    },
  }));
  return model.deltaDecorations(prevIds, decorations);
}
