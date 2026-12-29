// Runs on Amplify's builder. Only the two public client settings reach the page.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';

const { site, marker } = JSON.parse(readFileSync('revision.json', 'utf8'));
const filters = { v1: 'eq.confirmed', bridge: 'in.(confirmed,issued)', v2: 'eq.issued' };
const base = new URL(process.env.AMPLIFY_BACKEND_URL);
const key = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY;
if (
  !key ||
  !Object.hasOwn(filters, site) ||
  !/^[0-9a-f]{32}$/.test(marker) ||
  base.protocol !== 'https:' ||
  !base.hostname.endsWith('.backend.amplify.app') ||
  base.username ||
  base.password ||
  base.port
)
  throw Error('Invalid public build settings');

const endpoint = new URL('/rest/tickets', base);
endpoint.search = new URLSearchParams({ select: 'seat', status: filters[site], order: 'seat.asc' });
const settings = JSON.stringify({ endpoint, key }).replaceAll('<', '\\u003c');
const template = readFileSync('door.html', 'utf8');
mkdirSync('dist', { recursive: true });
writeFileSync(
  'dist/index.html',
  template
    .replace('{{site}}', site)
    .replace('{{marker}}', marker)
    .replace('{{origin}}', base.origin)
    .replace('{{settings}}', () => settings),
);
