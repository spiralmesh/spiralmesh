// The library's old lookup ignores the selected tool group.
function matches(item, query, category) {
  const queryText = query.trim().toLowerCase();
  const searchable = (item.title + ' ' + item.description).toLowerCase();
  return searchable.includes(queryText);
}

function resetFilters(query, category) {
  return {query: query, category: ''};
}
