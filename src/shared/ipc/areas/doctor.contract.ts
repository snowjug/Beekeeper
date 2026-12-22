/** IPC schemas of the PC doctor's health view. */
import { z } from 'zod';
import type { DoctorMemoryView, HealthCheck, LiveAnswer } from '../../hive/doctor/health';

const out = <T>() => z.custom<T>();

export const doctorInvokeSchemas = {
  'doctor:live': { input: z.void(), output: out<LiveAnswer>() },
  'doctor:check': { input: z.void(), output: out<HealthCheck>() },
  'doctor:checkUnderWay': { input: z.void(), output: out<boolean>() },
  'doctor:pendingCheck': { input: z.void(), output: out<HealthCheck | null>() },
  'doctor:memory': { input: z.void(), output: out<DoctorMemoryView>() },
  'doctor:forgetMemory': { input: z.void(), output: out<{ ok: boolean }>() },
  'doctor:history': { input: z.void(), output: out<{ left: boolean }>() },
  'doctor:removeHistory': { input: z.void(), output: out<{ ok: boolean }>() },
};

export const doctorEventSchemas = {
  'doctor:memoryChanged': out<Record<string, never>>(),
};
