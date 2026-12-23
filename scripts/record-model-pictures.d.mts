import type { Server } from 'node:http';

export declare function createRecorder(options: {
  out: string;
  to: string;
  log?: (line: string) => void;
}): Server;
