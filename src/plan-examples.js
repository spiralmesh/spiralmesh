import { itemsFromFile, REQUESTS } from './developer-project-profile.js';

// Derive examples locally from the same approved field and category choices as the project oracle.
export function libraryPlanExamples(project) {
  if (!project?.files?.['items.js'] || !REQUESTS.includes(project.request)) return [];
  const rows = itemsFromFile(project.files['items.js']);
  const titlesOnly = project.request === REQUESTS[1];
  const searchable = row => (titlesOnly ? row.title : row.title + ' ' + row.description).toLowerCase();
  const first = rows[0];
  function example(term, category) {
    const matches = rows.filter(row => row.category === category && searchable(row).includes(term.toLowerCase()));
    const names = matches.slice(0, 3).map(row => JSON.stringify(row.title)).join(', ');
    const rest = matches.length > 3 ? ' and ' + (matches.length - 3) + ' more' : '';
    return 'Search ' + JSON.stringify(term) + ' in ' + JSON.stringify(category) + ' should show ' + (names + rest || 'no items') + '.';
  }
  let absent = 'no-match';
  while (rows.some(row => searchable(row).includes(absent))) absent += 'x';
  return [
    example(first.title, first.category),
    example(absent, first.category),
    'Reset should clear the search and the category and show all ' + rows.length + ' original items.',
  ];
}
