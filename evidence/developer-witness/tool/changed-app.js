// The library's old lookup ignores the selected tool group.
function matches(item, query, category) {
  const queryText = query.trim().toLowerCase();
  const searchable = item.title.toLowerCase();
  return (!category || item.category === category) && searchable.includes(queryText);
}

function resetFilters(query, category) {
  return {query: '', category: ''};
}
