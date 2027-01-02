/// <reference lib="webworker" />
import { handleRequest } from '@audytor/engine';
import { createLedgerImportHandler, isLedgerRequest } from './app/engine/ledger-import';

const handleLedger = createLedgerImportHandler((message) => postMessage(message));

addEventListener('message', ({ data }: MessageEvent<unknown>) => {
  if (isLedgerRequest(data)) handleLedger(data);
  else postMessage(handleRequest(data));
});
