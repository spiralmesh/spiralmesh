'use strict';
const queryControl = document.getElementById('query');
const categoryControl = document.getElementById('category');
const resultList = document.getElementById('results');
const summary = document.getElementById('summary');
for (const category of new Set(CATALOG_ITEMS.map(item => item.category))) {
  const option = document.createElement('option');
  option.value = category;
  option.textContent = category;
  categoryControl.append(option);
}

function render() {
  const rows = CATALOG_ITEMS.filter(item => matches(item, queryControl.value, categoryControl.value));
  summary.textContent = rows.length + (rows.length === 1 ? ' item' : ' items');
  resultList.replaceChildren(...rows.map(item => {
    const li = document.createElement('li');
    li.dataset.id = item.id;
    const title = document.createElement('strong');
    title.textContent = item.title;
    const description = document.createElement('span');
    description.textContent = item.description;
    li.append(title, description);
    return li;
  }));
}

queryControl.addEventListener('input', render);
categoryControl.addEventListener('change', render);
document.getElementById('reset').addEventListener('click', () => {
  const state = resetFilters(queryControl.value, categoryControl.value);
  queryControl.value = state.query;
  categoryControl.value = state.category;
  render();
  queryControl.focus();
});
render();
