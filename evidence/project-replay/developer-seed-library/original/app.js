// The seed exchange matches title and description; category selection is currently lost.
function matches(item, query, category) {
  const text = (item.title + ' ' + item.description).toLowerCase();
  const term = query.trim().toLowerCase();
  const categoryMatches = !category || item.category === category;
  return text.includes(term) || categoryMatches;
}

function resetFilters(query, category) {
  return {query: '', category: category};
}
