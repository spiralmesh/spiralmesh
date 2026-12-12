import { mountCatalog } from './catalog.mjs';

async function openCatalog() {
  const response = await fetch(new URL('./catalog-settings.json', import.meta.url), { cache: 'no-store' });
  if (!response.ok) throw new Error('settings unavailable');
  mountCatalog(document, await response.json());
}

openCatalog().catch(() => {
  document.getElementById('summary').textContent = 'The catalog settings could not be loaded. Open the project preview and try again.';
});
