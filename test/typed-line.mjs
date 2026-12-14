// Beta 1.1 S22: what a person types is the line the project page shows, and that line ends with a task code. A line with
// no code opens no new task. So a test whose window or chat "types the line" reads the code here as the page does: from
// the project view, where exactly one task waits for a seat of that kind. With no such task, or with more than one, the
// line has no code, and the store answers that itself.
// Returns the body of the opening call: { code } or {}.
export function shownLine(brain, client) {
  const codes = [];
  for (const row of brain.view().projects) {
    let work = null;
    try { work = brain.project(row.id).work; } catch { /* a project that cannot be shown shows no line */ }
    for (const task of work?.tasks ?? [])
      if (task.state === 'dispatched' && task.ai === client && task.dispatch?.code) codes.push(task.dispatch.code);
  }
  return codes.length === 1 ? { code: codes[0] } : {};
}
