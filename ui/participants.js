// The screen can propose a team or show an eligible move. The service checks every choice again.
// No network request, model probe or worker launch happens when this script loads or renders.
(() => {
  'use strict';
  const who = (view, ai) => ai === 'local' ? 'Ember via Ollama' : view.labels?.[ai] ?? ai;
  const route = view => '/api/brain/projects/' + encodeURIComponent(view.project.id);
  const allowed = view => (view.roster ?? []).filter(item => item.available &&
    (item.id === 'claude' || item.id === 'codex' || (item.id === 'local' && item.invitationOnly && !view.source && view.live)));
  const usable = (view, ai) => allowed(view).some(item => item.id === ai);
  const names = (view, ids) => [...new Set(ids)].map(ai => who(view, ai)).join(', ');
  function pair(view, author, reviewer, useBackup) {
    if (author === reviewer || !usable(view, author) || !usable(view, reviewer) || reviewer === 'local') return null;
    const tasks = view.plan.tasks.map(task => {
      const { backup, ...fields } = task;
      const check = task.role === 'check';
      const ai = check ? reviewer : author;
      const reserve = author === 'local' ? (reviewer === 'claude' ? 'codex' : 'claude') : (check ? author : reviewer);
      return { ...fields, ai, ...(useBackup ? { backup: reserve } : {}),
        reason: check ? 'You chose a separate reviewer.' : 'You chose this participant to do the work.' };
    });
    return tasks;
  }

  function panel({ h, view, shown, act, api, rehearsal }) {
    if (!view?.plan || view.integrity?.ok === false || view.plan.legacy || !view.plan.goalCurrent) return null;
    const plan = view.plan;
    if (plan.state !== 'draft') {
      const task = view.work?.tasks?.find(item => item.transfer);
      if (!task || !view.live || rehearsal) return null;
      const to = who(view, task.transfer.to);
      return h('details', { class: 'card participant-transfer' },
        h('summary', {}, 'Need to move unfinished task ' + task.position + '?'),
        h('p', {}, 'Only ' + to + ', the backup on your plan, can take over here. Saved results and current decisions stay. ' +
          'Unsaved edits in ' + who(view, task.ai) + ' will not transfer. That session can no longer save this task.'),
        h('p', { class: 'muted' }, view.plan.payers?.[task.transfer.to]?.text),
        h('button', { type: 'button', class: 'btn', onclick: () => act(() =>
          api('POST', route(view) + '/work/transfer', task.transfer), 'Task moved to ' + to + '.') }, 'Transfer to ' + to));
    }
    const group = role => names(view, plan.tasks.filter(t => (t.role === 'check') === role).map(t => t.ai));
    const backups = names(view, plan.tasks.map(t => t.backup).filter(Boolean));
    const box = h('section', { class: 'card participant-team' },
      h('h3', {}, rehearsal ? 'Sample team · offline' : 'My AI partners for this plan'),
      h('p', {}, 'Work — ' + (group(false) || 'None') + '. Review — ' + (group(true) || 'None') + '. Backup — ' + (backups || 'None') + '.'),
      h('p', { class: 'muted' }, rehearsal ? 'These are simulated roles. No real partner is connected.' :
        'The draft proposes roles. Review the task list and billing before approval. No connection or acceptance is assumed.'));
    if (!view.live && !rehearsal) return box;
    const blank = label => h('option', { value: '' }, label);
    const chooser = (label, entries) => h('select', { 'aria-label': label }, blank('Choose ' + label),
      entries.map(item => h('option', { value: item.id }, who(view, item.id))));
    const choices = allowed(view);
    const lead = chooser('who does the work', choices);
    const review = chooser('who checks it', choices.filter(item => item.id !== 'local'));
    const backup = h('input', { type: 'checkbox' });
    const detail = h('p', { role: 'status' });
    const save = h('button', { type: 'button', class: 'btn', disabled: true, onclick: () => {
      const tasks = pair(view, lead.value, review.value, backup.checked);
      if (!tasks) return;
      return act(() => api('POST', route(view) + '/plan', { baseRevision: plan.revision, tasks,
        leftOut: plan.leftOut, unchecked: plan.unchecked, ...shown }), 'Team saved to your draft. Review it before approval.');
    } }, 'Update draft team');
    const update = () => {
      const tasks = pair(view, lead.value, review.value, backup.checked);
      save.disabled = !tasks;
      detail.textContent = !tasks ? 'Choose two different participants.' :
        'All writing and work go to ' + who(view, lead.value) + '. Existing checks go to ' + who(view, review.value) + '. ' +
        (backup.checked ? 'Eligible backups — ' + names(view, tasks.map(t => t.backup)) + '.' : 'No backup. A stall waits for you.');
    };
    for (const field of [lead, review, backup]) field.addEventListener('change', update);
    box.append(h('details', {}, h('summary', {}, 'Choose a different team'),
      h('p', {}, 'This updates the whole draft. You can also change individual tasks in the plan.'),
      h('div', { class: 'row wrap' }, h('label', {}, 'Lead ', lead), h('label', {}, 'Reviewer ', review)),
      h('label', {}, backup, ' Include backups under the same approval'),
      detail, save));
    if (usable(view, 'local')) box.append(h('p', { class: 'muted' },
      'Ember is optional. Each local task needs your selection and an invitation. Only the pinned article11:3.0 model on this PC can answer. ' +
      'It can decline. No personal memory is loaded. Reviewers and hosted backups can see the saved work through their own apps.'));
    return box;
  }

  function selection({ h, view, task, api, act }) {
    const local = task.ai === 'local';
    const recipient = who(view, task.ai);
    const root = h('section', { class: 'card participant-selection' });
    const result = h('div', { 'aria-live': 'polite' });
    const fields = [];
    let version = 0;
    const field = (label, kind, value, required = false) => {
      const input = h('input', { type: 'checkbox', checked: required, disabled: required });
      input.addEventListener('change', () => { version++; result.replaceChildren(); });
      fields.push({ input, kind, value });
      root.append(h('label', {}, input, ' ' + label + (required ? ' (required)' : '')));
    };
    root.append(h('p', {}, 'The project request, goal, current decisions, task and reported concerns travel with the handoff. ' +
      'Select only the earlier results or files that ' + recipient + ' needs.'));
    for (const earlier of view.work.tasks) {
      const file = earlier.files?.at(-1);
      const required = task.select.requiredInput === earlier.id || task.reviews?.includes(earlier.id);
      if (!file || (earlier.position >= task.position && !required)) continue;
      field('Task ' + earlier.position + ' — ' + earlier.title, 'inputs',
        { task: earlier.id, attempt: file.attempt, sha256: file.sha256 }, required);
    }
    (view.files ?? []).forEach((file, i) => field(file.name + ' · ' + file.bytes + ' bytes', 'ownerFiles',
      { file: 'F' + (i + 1), sha256: file.sha256 }));
    const preview = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
      const token = ++version;
      const data = { task: task.id, basis: task.select.basis, recipient: task.ai, inputs: [], ownerFiles: [] };
      for (const { input, kind, value } of fields) if (input.checked) data[kind].push(value);
      result.replaceChildren(h('p', {}, 'Checking your selection…'));
      try {
        const p = await api('POST', route(view) + '/work/preview-card', data);
        if (token !== version) return;
        result.replaceChildren(h('p', {}, 'Ready for ' + recipient + '. Selected files — ' +
          (p.card.ownerFiles?.map(file => file.name).join(', ') || 'none') + '. Earlier results — ' +
          (p.card.inputs.map(item => item.title).join(', ') || 'none') + '.'),
        h('details', {}, h('summary', {}, 'Read the exact task and file references'), h('pre', { class: 'brain-file' }, JSON.stringify(p.card, null, 2))),
        h('p', {}, local ? 'This permits up to two local generations. A private invitation with no project details comes first. ' +
          'Only a yes allows this task and the selected file contents to follow. No cloud fallback.' :
          'The approved app can receive this task and the selected files through its own account. Its limits and prices apply.'),
        h('button', { type: 'button', class: 'btn primary', onclick: () => {
          if (token !== version) return;
          return act(() => api('POST', route(view) + '/work/select-card', { ...data, card: p.cardSha256 }), 'Selection recorded.');
        } }, local ? 'Invite Ember for this task' : 'Give this selection to ' + recipient));
      } catch (error) {
        if (token === version) result.replaceChildren(h('p', { role: 'alert' },
          error.code === 'LOCAL_CARD_TOO_BIG' ? 'This exceeds the local limit. Choose fewer files or results.' : error.message));
      }
    } }, 'Review handoff');
    root.append(h('div', { class: 'row' }, preview), result);
    return root;
  }

  function next(options) {
    const { h, view, task, api, act } = options;
    if (task.held || !view.live || !view.integrity?.ok) return null;
    if (task.select) return { text: 'Task ' + task.position + ' needs your selection for ' + who(view, task.ai) + '.',
      needs: true, due: task.position, button: selection(options) };
    if (task.ai !== 'local') return null;
    if (task.state === 'dispatched') return { text: task.dispatch?.state === 'opened' ?
      'Ember accepted the invitation. Waiting for the local result.' : 'Checking the local runtime and asking Ember. No project text goes out before acceptance.' };
    if (task.state !== 'interrupted') return null;
    const why = { LOCAL_DECLINED: 'Ember declined the invitation. No project data was sent.',
      LOCAL_IDENTITY_UNVERIFIED: 'The local model or its runtime could not be verified. Check the signed Ollama installation, pinned model and cloud-disabled setting.',
      LOCAL_SERVICE_BUSY: 'The local service is busy. Wait for it to finish before trying again.',
      LOCAL_CARD_TOO_BIG: 'This task is too large for the local model. Select fewer files or results.',
      LOCAL_REPLY_UNVERIFIED: 'The local response could not be verified. Nothing was saved.',
      LOCAL_TIMED_OUT: 'The local invitation or work timed out.' };
    return { text: (why[task.reason] ?? 'This local attempt ended.') +
      (task.transfer ? ' You can transfer the unfinished task below.' : '') + ' A new attempt needs a new invitation.',
      needs: true, due: task.position, button: h('button', { class: 'btn', type: 'button', onclick: () =>
        act(() => api('POST', route(view) + '/work/retry', { task: task.id, attempt: task.attempt })) }, 'Prepare a new selection') };
  }
  globalThis.Participants = Object.freeze({ panel, next });
})();
