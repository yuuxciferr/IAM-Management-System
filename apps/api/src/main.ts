import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

const app = await buildApp(loadConfig());
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}
await app.listen({ host: '0.0.0.0', port: 3000 });
