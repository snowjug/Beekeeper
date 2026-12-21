import { join } from 'node:path';
import log from 'electron-log/main';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import { forTheLog } from './guardian/record';
import { rotateLogFile } from './logRotation';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 5;

export type AppLogger = Logger & { scope(name: string): Logger };

/**
 * File logging with rotation (5 files x 5 MB) under <userData>/logs. What the logger is handed is kept only as `forTheLog` has it: a text that is plain, or the text of a failure that the
 * program wrote, a number, a boolean, and a label for all else (see `record.ts`). In development the console shows the values as they are, for the person who runs the program and for as long
 * as it runs: it is never kept.
 */
export function initLogging(logsDir: string, isDev: boolean): AppLogger {
  log.initialize();
  log.transports.file.resolvePathFn = () => join(logsDir, 'main.log');
  log.transports.file.maxSize = MAX_FILE_BYTES;
  log.transports.file.archiveLogFn = (file) => {
    try {
      rotateLogFile(file.path, MAX_FILES);
    } catch (error) {
      console.warn('log rotation failed', failureForLog(error));
    }
  };
  log.transports.file.level = 'info';
  log.transports.console.level = isDev ? 'debug' : 'warn';
  log.hooks.push((message, _transport, transportName) => ({
    ...message,
    data:
      isDev && transportName === 'console'
        ? message.data
        : message.data.map((entry) => forTheLog(entry)),
  }));
  return log;
}
