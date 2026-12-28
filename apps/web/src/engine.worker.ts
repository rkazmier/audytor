/// <reference lib="webworker" />
import { handleRequest } from '@audytor/engine';

addEventListener('message', ({ data }: MessageEvent<unknown>) => {
  postMessage(handleRequest(data));
});
