import { describeMetadataStore } from '../contract/metadata-store';
import { openNodeMetadata } from '../../src/node/metadata';

describeMetadataStore('node', async () => openNodeMetadata(':memory:', 'migrations'));
