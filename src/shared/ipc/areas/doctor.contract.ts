/** IPC schemas of the PC doctor's health view. */
import { z } from 'zod';
import type { HealthCheck, LiveAnswer } from '../../hive/doctor/health';

const out = <T>() => z.custom<T>();

export const doctorInvokeSchemas = {
  'doctor:live': { input: z.void(), output: out<LiveAnswer>() },
  'doctor:check': { input: z.void(), output: out<HealthCheck>() },
};
