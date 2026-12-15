import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { openD1Metadata } from '../../src/cloudflare/metadata';
import { describeMetadataStore } from '../contract/metadata-store';

describeMetadataStore('cloudflare d1', async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  return openD1Metadata(env.DB);
});
