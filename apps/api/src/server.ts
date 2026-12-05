import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { InMemorySessionStore } from './auth/sessions.js';
import { loadConfig } from './config.js';
import { loadDataset } from './data/dataset.js';
import { InMemoryGroupRepository } from './groups/repository.js';
import { InMemoryPlaceRepository } from './places/repository.js';
import { InMemoryUserPlaceRepository } from './users/user-places.js';

const config = loadConfig();

// DATA_DIR is relative to apps/api. The server stops here if the dataset breaks a rule.
const apiDir = fileURLToPath(new URL('..', import.meta.url));
const dataset = await loadDataset(resolve(apiDir, config.DATA_DIR));

// No sign-in and no database yet (issues #6 and #10): every caller is anonymous.
const app = createApp({
  places: new InMemoryPlaceRepository(dataset.places),
  groups: new InMemoryGroupRepository(),
  userPlaces: new InMemoryUserPlaceRepository(),
  sessions: new InMemorySessionStore(),
  cursorSecret: config.CURSOR_SECRET,
});

app.listen(config.PORT, () => {
  console.log(
    `AI Travel Planner API on http://localhost:${config.PORT} (${dataset.places.length} places)`,
  );
});
