import { mountCatalog } from './catalog.mjs';

async function readJson(name) {
  const response = await fetch(new URL(name, import.meta.url), { cache: 'no-store' });
  if (!response.ok) throw new Error('Catalog unavailable');
  return response.json();
}

async function openCatalog() {
  const [settings, items] = await Promise.all([readJson('./catalog-settings.json'), readJson('./catalog-items.json')]);
  mountCatalog(document, settings, items);
}

openCatalog().catch(() => {
  document.getElementById('summary').textContent = 'The catalog could not be loaded. Open the project preview and try again.';
});
