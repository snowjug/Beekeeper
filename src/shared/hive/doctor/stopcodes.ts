/**
 * The stop codes of Windows (the code of a blue screen) that the doctor can say something plain about: a closed table, written here and in no way read from the PC, so that what the
 * user is told of a code is OUR words and never what a record of the log said. A code that is not in it is told as the code and nothing more (the model may explain it from what it
 * knows, and says so). The codes are the ones that a PC at home meets most; their usual causes are the causes that Microsoft and the makers of the drivers name for them, in words that
 * a person who does not repair PCs can act on, and no code says more than "this is where to look first": a blue screen has a cause that only its dump can tell.
 */

/** What a stop code most often comes from, so that the advice is one of a few. */
export const STOP_CAUSES = [
  'driver',
  'memory',
  'disk',
  'video',
  'power',
  'hardware',
  'system',
] as const;
export type StopCause = (typeof STOP_CAUSES)[number];

export interface StopCode {
  /** The code as Windows writes it: "0x" and eight lower case hex digits. */
  readonly code: string;
  /** The name of the bug check, as Microsoft documents it. */
  readonly name: string;
  readonly cause: StopCause;
  /** What it means and where to look first, as one or two sentences for a person. */
  readonly words: string;
}

/** What the user can do about each kind of cause, in one sentence that says what to try first. */
export const CAUSE_ADVICE: Readonly<Record<StopCause, string>> = {
  driver:
    'Update the drivers that were installed or changed just before the first blue screen (the graphics, network and storage drivers first), from Windows Update or from the maker of the PC; if it began after an update, uninstall that update.',
  memory:
    'Run the Windows Memory Diagnostic (search for it in the Start menu) and, if it finds a fault, replace the memory module; remove any memory overclock (XMP or EXPO) in the BIOS while testing.',
  disk: 'Back up your files first. Then check the drive (chkdsk, and the health report of the maker of the drive), and check that its cable or slot is firm.',
  video:
    'Install the latest driver for the graphics card from its maker, using the clean install option; check the temperature of the card and remove any overclock.',
  power:
    'Update the drivers of the chipset, storage and network, and turn off fast startup; if it happens when the PC sleeps or wakes, update its BIOS.',
  hardware:
    'Remove any overclock, check that the processor and the graphics card stay cool, update the BIOS, and test the memory; if it goes on, the hardware may be faulty.',
  system:
    'Run "sfc /scannow" and then "DISM /Online /Cleanup-Image /RestoreHealth" in an administrator terminal to repair the files of Windows; if it goes on, back up your files and reset Windows.',
};

const codeOf = (value: number): string => `0x${value.toString(16).padStart(8, '0')}`;

const entry = (value: number, name: string, cause: StopCause, words: string): StopCode => ({
  code: codeOf(value),
  name,
  cause,
  words,
});

export const STOP_CODES: readonly StopCode[] = [
  entry(
    0x0a,
    'IRQL_NOT_LESS_OR_EQUAL',
    'driver',
    'A driver, or a piece of hardware, used memory in a way that it must not. A faulty or out-of-date driver is the usual cause, and bad memory sometimes.',
  ),
  entry(
    0x1a,
    'MEMORY_MANAGEMENT',
    'memory',
    'Windows found a serious fault in how the memory is handled. Faulty memory is the usual cause, and a faulty driver sometimes.',
  ),
  entry(
    0x1e,
    'KMODE_EXCEPTION_NOT_HANDLED',
    'driver',
    'A driver, or a part of Windows, hit an error that it could not recover from. A faulty driver is the usual cause.',
  ),
  entry(
    0x3b,
    'SYSTEM_SERVICE_EXCEPTION',
    'driver',
    'A driver, or something that runs in the core of Windows, hit an error that it could not recover from. A faulty driver (often a graphics driver) or damaged system files are the usual causes.',
  ),
  entry(
    0x50,
    'PAGE_FAULT_IN_NONPAGED_AREA',
    'memory',
    'Windows looked for something in memory that was not there. Faulty memory, a faulty driver or damaged files on the drive are the usual causes.',
  ),
  entry(
    0x7a,
    'KERNEL_DATA_INPAGE_ERROR',
    'disk',
    'Windows could not read data that it needed from the drive into memory. A failing drive, a loose cable or slot, or faulty memory are the usual causes.',
  ),
  entry(
    0x7b,
    'INACCESSIBLE_BOOT_DEVICE',
    'disk',
    'Windows lost access to the drive that it starts from. A storage driver or controller setting that changed (in the BIOS, for one), or a failing drive, are the usual causes.',
  ),
  entry(
    0x7e,
    'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED',
    'driver',
    'A driver, or something that runs in the core of Windows, hit an error that it could not recover from. A faulty or out-of-date driver is the usual cause.',
  ),
  entry(
    0x7f,
    'UNEXPECTED_KERNEL_MODE_TRAP',
    'hardware',
    'The processor met a fault that Windows could not handle. Faulty or overclocked memory, overheating, or a faulty driver are the usual causes.',
  ),
  entry(
    0x9c,
    'MACHINE_CHECK_EXCEPTION',
    'hardware',
    'The processor reported a hardware error that could not be corrected. Overheating, an overclock, a failing processor or faulty memory are the usual causes.',
  ),
  entry(
    0x9f,
    'DRIVER_POWER_STATE_FAILURE',
    'power',
    'A driver did not answer when the PC went to sleep, woke up or shut down. An out-of-date driver (storage, network, graphics) or a power setting is the usual cause.',
  ),
  entry(
    0xbe,
    'ATTEMPTED_WRITE_TO_READONLY_MEMORY',
    'driver',
    'A driver tried to write to memory that it may only read. A faulty or out-of-date driver is the usual cause.',
  ),
  entry(
    0xc2,
    'BAD_POOL_CALLER',
    'driver',
    'A program or a driver asked Windows for memory in a way that is not allowed. A faulty or out-of-date driver is the usual cause.',
  ),
  entry(
    0xd1,
    'DRIVER_IRQL_NOT_LESS_OR_EQUAL',
    'driver',
    'A driver used memory in a way that it must not. A faulty or out-of-date driver (network, graphics and storage drivers most often) is the usual cause.',
  ),
  entry(
    0xea,
    'THREAD_STUCK_IN_DEVICE_DRIVER',
    'video',
    'A driver, most often the graphics driver, got stuck and the screen froze. An out-of-date graphics driver, or a graphics card that is too hot or faulty, is the usual cause.',
  ),
  entry(
    0xef,
    'CRITICAL_PROCESS_DIED',
    'system',
    'A part of Windows that it cannot run without ended. Damaged system files, a failing drive or a faulty driver are the usual causes.',
  ),
  entry(
    0xf4,
    'CRITICAL_OBJECT_TERMINATION',
    'disk',
    'A part of Windows that it cannot run without was ended, most often because the drive that it runs from stopped answering. A failing drive, or a loose cable or slot, are the usual causes.',
  ),
  entry(
    0x101,
    'CLOCK_WATCHDOG_TIMEOUT',
    'hardware',
    'One of the processors did not answer in time. An overclock, overheating, out-of-date firmware or a faulty processor are the usual causes.',
  ),
  entry(
    0x109,
    'CRITICAL_STRUCTURE_CORRUPTION',
    'hardware',
    'Windows found that a part of its own code or data was changed in memory. Faulty memory or a faulty driver are the usual causes.',
  ),
  entry(
    0x116,
    'VIDEO_TDR_FAILURE',
    'video',
    'The graphics driver stopped answering and could not recover. An out-of-date graphics driver, overheating or an overclock of the graphics card are the usual causes.',
  ),
  entry(
    0x119,
    'VIDEO_SCHEDULER_INTERNAL_ERROR',
    'video',
    'The graphics system found a fault in itself. A faulty or out-of-date graphics driver, or a faulty graphics card, are the usual causes.',
  ),
  entry(
    0x124,
    'WHEA_UNCORRECTABLE_ERROR',
    'hardware',
    'The hardware reported a fatal error that could not be corrected (the processor, the memory, a drive or the main board). Overheating, an overclock or failing hardware are the usual causes.',
  ),
  entry(
    0x133,
    'DPC_WATCHDOG_VIOLATION',
    'driver',
    'A driver took too long to do its work. An out-of-date driver or firmware, most often of a drive (an SSD, for one), is the usual cause.',
  ),
  entry(
    0x139,
    'KERNEL_SECURITY_CHECK_FAILURE',
    'driver',
    'Windows found that something in memory had been damaged. A faulty driver, or faulty memory, are the usual causes.',
  ),
  entry(
    0x13a,
    'KERNEL_MODE_HEAP_CORRUPTION',
    'driver',
    'A driver damaged the memory that Windows uses for itself. A faulty or out-of-date driver is the usual cause.',
  ),
];

const STOP_CODE_SHAPE = /^0x[0-9a-f]{1,8}$/;

/**
 * A stop code in the one way that the doctor keeps it ("0x" and eight lower case hex digits), or null when it is not a stop code: a value of one to eight hex digits with its
 * "0x". What a record of the log says is data written by someone else, and nothing but a hex code goes any further.
 */
export function normalStopCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (!STOP_CODE_SHAPE.test(lower)) return null;
  return `0x${lower.slice(2).padStart(8, '0')}`;
}

/** What the doctor knows of a stop code, or null when it is not one of the table. */
export function stopCodeOf(raw: unknown): StopCode | null {
  const code = normalStopCode(raw);
  return code === null ? null : (STOP_CODES.find((known) => known.code === code) ?? null);
}
