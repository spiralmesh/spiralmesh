export function mountCatalog(doc, settings, kits) {
  const query = doc.getElementById('query');
  const reset = doc.getElementById('reset');
  const list = doc.getElementById('kits');
  const summary = doc.getElementById('summary');

  function refresh() {
    const term = query.value.trim().toLowerCase();
    const matches = kits.filter(kit =>
      [kit.title, kit.description].some(text => text.toLowerCase().includes(term))
    );
    const rows = matches.map(kit => {
      const item = doc.createElement('li');
      const title = doc.createElement('h2');
      const description = doc.createElement('p');
      title.textContent = kit.title;
      description.textContent = kit.description;
      item.append(title, description);
      return item;
    });
    list.replaceChildren(...rows);
    summary.textContent = matches.length
      ? String(matches.length) + (matches.length === 1 ? ' item' : ' items')
      : settings.emptyMessage;
  }

  reset.textContent = settings.resetLabel;
  reset.addEventListener('click', () => {
    query.value = '';
    refresh();
    query.focus();
  });
  query.addEventListener('input', refresh);
  query.disabled = false;
  reset.disabled = false;
  refresh();
}
