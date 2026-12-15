import { SharedDatabase } from './engine';

export { SharedDatabase };

export type Env = {
  DB: D1Database;
  BLOBS: R2Bucket;
  SHARED_DB: DurableObjectNamespace<SharedDatabase>;
};

export default {
  async fetch(): Promise<Response> {
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
