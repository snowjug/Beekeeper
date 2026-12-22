/**
 * Errors that Windows shows, in plain words (DO-10): a closed table of the codes that a person at home meets most (the code of a failed update or install, of a program that stopped,
 * of a drive that did not answer, of a blue screen), written here and read from nowhere, so that what the user is told of a code is OUR words and never what a page or a record
 * said. Nothing is asked of the PC and nothing of the network: the code that the user wrote is looked up in this table. A code that is not in it is told by its shape ("a Windows Update
 * error", "a status of the kernel") and nothing more: the model may explain it from what it knows, and says that it is a guess. The names and the numbers are the ones that Microsoft
 * documents (the system error codes, NTSTATUS, HRESULT and the Windows Update error reference); the words and the advice are ours, and say what a code means and where to look first,
 * never why it happened on this PC: that a code cannot tell.
 *
 * A bare number is never taken for the one thing that it could be: `0xA` is the stop code of a blue screen and also the Windows error 10, and the answer says both and asks which one
 * the user saw. A decimal number is a Windows error (what `net helpmsg`, an installer and `GetLastError` say), and a stop code is only ever written in hex.
 */
import { CAUSE_ADVICE, STOP_CODES, stopCodeOf, type StopCode } from './stopcodes';
import { WATCHED_PROVIDERS, watchedEvent, type EventArea } from './events';

/** Where a code comes from: the system errors that a program reports, the general codes of components (HRESULT), the status of the kernel, and the updates of Windows. */
export const ERROR_SPACES = ['win32', 'hresult', 'ntstatus', 'update'] as const;
export type ErrorSpace = (typeof ERROR_SPACES)[number];

/** What an error most often comes from, so that the advice is one of a few and is said the same way each time. */
export const ERROR_CLASSES = [
  'permission',
  'missing',
  'in-use',
  'space',
  'memory',
  'bad-request',
  'format',
  'device',
  'network',
  'sign-in',
  'service',
  'install',
  'update',
  'crash',
  'unspecified',
  'cancelled',
  'restart',
  'file-damaged',
  'security',
] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];

/** What the user can try first for each kind of error, in one or two sentences. */
export const CLASS_ADVICE: Readonly<Record<ErrorClass, string>> = {
  permission:
    'Try again as an administrator (right-click the program and choose Run as administrator), check that the file or folder is not read-only and that your account may change it, and check that a security program is not blocking it.',
  missing:
    'Check that the file, folder, drive or program is where it should be (it may have been moved, deleted or never installed) and that its name is right; if a program shows the message, reinstall that program.',
  'in-use':
    'Close the program that is using it (a restart of the PC closes them all) and try again; if it goes on, the Resource Monitor (the Associated Handles box of the CPU tab) shows which program holds the file.',
  space:
    'Free some room on the drive (Settings > System > Storage shows what takes it) and try again.',
  memory:
    'Close the programs that you do not use, restart the PC and try again; if it goes on, look at how much memory is free.',
  'bad-request':
    'Windows says that the program gave it something that it cannot use (a wrong value, name or path). That is usually a fault of the program or of what it was told: check that a name or path that you typed is right, and update or reinstall the program.',
  format:
    'Download or install the program again from its maker, and check that it is the version for this PC (32-bit, 64-bit or ARM) and that the download finished; a damaged copy or one of the wrong kind does not run.',
  device:
    'Back up your files first. Then check that the cable or slot of the drive or device is firm and check the drive with the health tool of its maker.',
  network:
    'Check that the PC is connected, and that the other computer, server or website is on and can be reached; try again in a few minutes.',
  'sign-in':
    'Check that the user name and password are typed right (and the caps lock), that the password was not changed, and, for a work or school account, ask who looks after it.',
  service:
    'Restart the PC and try again; check in Services (services.msc) that the service is not disabled; a service that fails again and again may need its program repaired or reinstalled.',
  install:
    'Close other installers, restart the PC and try again; for a program, download the installer again and run it as an administrator.',
  update:
    'Restart the PC and run Windows Update again; if it goes on, run the Windows Update troubleshooter (Settings > System > Troubleshoot > Other troubleshooters), make sure that the drive has room and that the PC is connected to the internet.',
  crash:
    'Restart the program, update or reinstall it, and install the updates of Windows; if it happens in many programs, test the memory (the Windows Memory Diagnostic) and update the drivers.',
  unspecified:
    'Windows gives no reason with this code. Note what you were doing when it appeared (which program or update showed it) and what changed just before: the name of that program together with the code is the best thing to search for.',
  cancelled:
    'Nothing is wrong with the PC: the operation was stopped, by you or by the program that ran it. Try it again.',
  restart: 'Restart the PC: the change takes effect, or is undone, when it starts again.',
  'file-damaged':
    'Restore the file from a backup or download it again; if many files are damaged, back up your files and check the drive (right-click the drive > Properties > Tools > Check), and repair the files of Windows with "sfc /scannow" in an administrator terminal.',
  security:
    'Do not open the file unless you are sure of where it came from; check it with your security program (Windows Security > Virus & threat protection), and download it again from its maker.',
};

/** The tool of the doctor that looks into a kind of error on this PC, when there is one. */
export const CLASS_TOOL: Readonly<Partial<Record<ErrorClass, string>>> = {
  device: 'check_events',
  update: 'check_events',
  network: 'check_network',
  memory: 'check_pc',
};

export interface ErrorEntry {
  readonly space: ErrorSpace;
  /** The number: for a system error the number that a program gets, for the others the 32-bit value. */
  readonly code: number;
  /** The name that Microsoft documents. */
  readonly name: string;
  /** What it means, as one or two sentences for a person. */
  readonly words: string;
  readonly kind: ErrorClass;
}

const system = (code: number, name: string, kind: ErrorClass, words: string): ErrorEntry => ({
  space: 'win32',
  code,
  name,
  kind,
  words,
});
const general = (code: number, name: string, kind: ErrorClass, words: string): ErrorEntry => ({
  space: 'hresult',
  code,
  name,
  kind,
  words,
});
const status = (code: number, name: string, kind: ErrorClass, words: string): ErrorEntry => ({
  space: 'ntstatus',
  code,
  name,
  kind,
  words,
});
const updating = (code: number, name: string, kind: ErrorClass, words: string): ErrorEntry => ({
  space: 'update',
  code,
  name,
  kind,
  words,
});

/** The system errors (what a program gets from Windows, `GetLastError`, `net helpmsg`): 0x8007 and the number in hex is the same error as an HRESULT. */
const SYSTEM_ERRORS: readonly ErrorEntry[] = [
  system(
    2,
    'ERROR_FILE_NOT_FOUND',
    'missing',
    'Windows could not find the file that it was asked for.',
  ),
  system(
    3,
    'ERROR_PATH_NOT_FOUND',
    'missing',
    'Windows could not find the folder, or the way to the file, that it was asked for.',
  ),
  system(
    4,
    'ERROR_TOO_MANY_OPEN_FILES',
    'memory',
    'The program has too many files open at the same time.',
  ),
  system(
    5,
    'ERROR_ACCESS_DENIED',
    'permission',
    'The program, or you, was not allowed to read, write or change something: a file, a folder, a setting or a device.',
  ),
  system(
    6,
    'ERROR_INVALID_HANDLE',
    'bad-request',
    'A program used something (a file, a window or a device) that was already closed or never opened: a fault inside a program.',
  ),
  system(
    8,
    'ERROR_NOT_ENOUGH_MEMORY',
    'memory',
    'There was not enough free memory for what was asked.',
  ),
  system(
    13,
    'ERROR_INVALID_DATA',
    'file-damaged',
    'The data that was read or given is not valid: a damaged file, or a program that was given something that it cannot use.',
  ),
  system(
    14,
    'ERROR_OUTOFMEMORY',
    'memory',
    'Windows could not find enough free memory to finish what was asked.',
  ),
  system(
    15,
    'ERROR_INVALID_DRIVE',
    'missing',
    'The drive that was asked for is not there: it may be unplugged, or its letter is wrong.',
  ),
  system(
    19,
    'ERROR_WRITE_PROTECT',
    'permission',
    'The disk, card or USB drive is write-protected, so nothing can be written to it: look for a lock switch on it, or a read-only setting.',
  ),
  system(
    21,
    'ERROR_NOT_READY',
    'device',
    'The drive or device did not answer: there may be no disk in it, it may still be starting, or it may be failing.',
  ),
  system(
    23,
    'ERROR_CRC',
    'device',
    'A drive could not read data correctly (a check of the data failed): a sign of a damaged disk, a bad cable or a scratched disc.',
  ),
  system(
    27,
    'ERROR_SECTOR_NOT_FOUND',
    'device',
    'A drive could not find the place on the disk that it was asked for: a sign of a damaged disk.',
  ),
  system(
    29,
    'ERROR_WRITE_FAULT',
    'device',
    'A drive or device did not accept what was written to it.',
  ),
  system(30, 'ERROR_READ_FAULT', 'device', 'A drive or device could not be read.'),
  system(
    31,
    'ERROR_GEN_FAILURE',
    'device',
    'A device that is connected to the PC is not working properly.',
  ),
  system(
    32,
    'ERROR_SHARING_VIOLATION',
    'in-use',
    'Another program is using the file, so this one cannot open it.',
  ),
  system(
    33,
    'ERROR_LOCK_VIOLATION',
    'in-use',
    'Another program has locked a part of the file, so this one cannot use it.',
  ),
  system(39, 'ERROR_HANDLE_DISK_FULL', 'space', 'The drive is full.'),
  system(
    50,
    'ERROR_NOT_SUPPORTED',
    'bad-request',
    'What was asked is not supported here (by this device, this drive or this version of Windows).',
  ),
  system(
    53,
    'ERROR_BAD_NETPATH',
    'network',
    'The other computer or the shared folder could not be found on the network: its name is wrong, it is off, or the network does not reach it.',
  ),
  system(
    55,
    'ERROR_DEV_NOT_EXIST',
    'network',
    'A network resource (a shared drive or a printer) is no longer available.',
  ),
  system(
    64,
    'ERROR_NETNAME_DELETED',
    'network',
    'The connection to a shared folder or a server was lost while it was in use.',
  ),
  system(
    65,
    'ERROR_NETWORK_ACCESS_DENIED',
    'permission',
    'The other computer refused access to the shared folder or printer.',
  ),
  system(
    67,
    'ERROR_BAD_NET_NAME',
    'network',
    'The name of the shared folder or printer was not found on that computer.',
  ),
  system(
    80,
    'ERROR_FILE_EXISTS',
    'bad-request',
    'A file with that name is already there: choose another name, or remove the old file.',
  ),
  system(
    87,
    'ERROR_INVALID_PARAMETER',
    'bad-request',
    'A program gave Windows a value that it does not accept. It is often a fault of the program, or a setting that was typed wrongly.',
  ),
  system(
    109,
    'ERROR_BROKEN_PIPE',
    'unspecified',
    'The other end of a connection between two programs was closed.',
  ),
  system(112, 'ERROR_DISK_FULL', 'space', 'There is not enough room on the drive.'),
  system(
    121,
    'ERROR_SEM_TIMEOUT',
    'device',
    'An operation took too long and Windows gave up: often a drive, a USB device or a network share that is slow or failing.',
  ),
  system(
    123,
    'ERROR_INVALID_NAME',
    'bad-request',
    'The name of a file, folder or drive has a character that is not allowed, or is written wrongly.',
  ),
  system(
    126,
    'ERROR_MOD_NOT_FOUND',
    'missing',
    'A program needs a file (a DLL) that is missing or cannot be loaded.',
  ),
  system(
    127,
    'ERROR_PROC_NOT_FOUND',
    'missing',
    'A program needs a function that its copy of a file (a DLL) does not have: the program and its files do not match.',
  ),
  system(
    145,
    'ERROR_DIR_NOT_EMPTY',
    'bad-request',
    'A folder cannot be removed because there is still something in it.',
  ),
  system(170, 'ERROR_BUSY', 'in-use', 'The thing that was asked for is in use.'),
  system(
    183,
    'ERROR_ALREADY_EXISTS',
    'bad-request',
    'Something with that name already exists, so it cannot be created again.',
  ),
  system(
    193,
    'ERROR_BAD_EXE_FORMAT',
    'format',
    'The file is not a program that this version of Windows can run: it may be damaged, not finished downloading, or built for another kind of PC.',
  ),
  system(
    216,
    'ERROR_EXE_MACHINE_TYPE_MISMATCH',
    'format',
    'The program is built for another kind of PC (32-bit, 64-bit or ARM) than this one.',
  ),
  system(
    225,
    'ERROR_VIRUS_INFECTED',
    'security',
    'A security program blocked the file because it looks like a virus or unwanted software.',
  ),
  system(
    995,
    'ERROR_OPERATION_ABORTED',
    'cancelled',
    'An operation was stopped before it finished, by the program or because a device was removed.',
  ),
  system(
    1053,
    'ERROR_SERVICE_REQUEST_TIMEOUT',
    'service',
    'A Windows service did not answer in time when it was asked to start or to stop.',
  ),
  system(
    1058,
    'ERROR_SERVICE_DISABLED',
    'service',
    'A service cannot start because it is turned off (disabled), or because the device that it serves is.',
  ),
  system(
    1060,
    'ERROR_SERVICE_DOES_NOT_EXIST',
    'service',
    'There is no service with that name on this PC: it was never installed, or has been removed.',
  ),
  system(1062, 'ERROR_SERVICE_NOT_ACTIVE', 'service', 'The service is not running.'),
  system(1067, 'ERROR_PROCESS_ABORTED', 'service', 'A process or a service ended unexpectedly.'),
  system(
    1068,
    'ERROR_SERVICE_DEPENDENCY_FAIL',
    'service',
    'A service did not start because another service that it needs did not start.',
  ),
  system(
    1069,
    'ERROR_SERVICE_LOGON_FAILED',
    'service',
    'A service did not start because the account that it runs as was not accepted: its password may have changed.',
  ),
  system(
    1075,
    'ERROR_SERVICE_DEPENDENCY_DELETED',
    'service',
    'A service needs another service that is missing or marked for removal.',
  ),
  system(
    1117,
    'ERROR_IO_DEVICE',
    'device',
    'Windows could not talk to a drive or device: a sign of a failing device, a bad cable or a loose connection.',
  ),
  system(
    1168,
    'ERROR_NOT_FOUND',
    'missing',
    'Windows could not find what it was asked for: a setting, a device or an item.',
  ),
  system(
    1223,
    'ERROR_CANCELLED',
    'cancelled',
    'The operation was stopped by the user (a click on Cancel or on No).',
  ),
  system(
    1225,
    'ERROR_CONNECTION_REFUSED',
    'network',
    'The other computer was reached but refused the connection: nothing listens there, or a firewall refuses it.',
  ),
  system(
    1231,
    'ERROR_NETWORK_UNREACHABLE',
    'network',
    'The place on the network cannot be reached from this PC.',
  ),
  system(
    1314,
    'ERROR_PRIVILEGE_NOT_HELD',
    'permission',
    'The program does not have a right that it needs: often it has to run as an administrator.',
  ),
  system(1326, 'ERROR_LOGON_FAILURE', 'sign-in', 'The user name or the password was not accepted.'),
  system(
    1359,
    'ERROR_INTERNAL_ERROR',
    'unspecified',
    'Windows reports an internal error and says no more of it.',
  ),
  system(
    1392,
    'ERROR_FILE_CORRUPT',
    'file-damaged',
    'A file or a folder is damaged and cannot be read: a sign of a damaged drive, or of a file that was not copied completely.',
  ),
  system(
    1450,
    'ERROR_NO_SYSTEM_RESOURCES',
    'memory',
    'Windows ran short of a resource that it needs for this (memory, handles or the like).',
  ),
  system(
    1460,
    'ERROR_TIMEOUT',
    'unspecified',
    'An operation took too long, and Windows gave up on it.',
  ),
  system(
    1603,
    'ERROR_INSTALL_FAILURE',
    'install',
    'The installer stopped with a fatal error. This code does not say why.',
  ),
  system(
    1618,
    'ERROR_INSTALL_ALREADY_RUNNING',
    'install',
    'Another installation or update is already running, so this one has to wait for it.',
  ),
  system(
    1619,
    'ERROR_INSTALL_PACKAGE_OPEN_FAILED',
    'install',
    'The installer file could not be opened: it may be damaged, not finished downloading, or not readable by your account.',
  ),
  system(
    1638,
    'ERROR_PRODUCT_VERSION',
    'install',
    'Another version of the same program is already installed.',
  ),
  system(
    1722,
    'RPC_S_SERVER_UNAVAILABLE',
    'service',
    'A Windows service on this PC or on another one did not answer: it is not running, or the network does not reach it.',
  ),
  system(
    1726,
    'RPC_S_CALL_FAILED',
    'service',
    'A request to a Windows service on this PC or on another one failed half way.',
  ),
  system(
    1789,
    'ERROR_TRUSTED_RELATIONSHIP_FAILURE',
    'sign-in',
    'The link of trust between this PC and its domain (a work or school network) is broken.',
  ),
  system(
    1816,
    'ERROR_NOT_ENOUGH_QUOTA',
    'memory',
    'Windows ran short of a limit (a quota) that is set for a program or an account.',
  ),
  system(
    1920,
    'ERROR_CANT_ACCESS_FILE',
    'permission',
    'Windows cannot open the file: it may be a protected file, or one that a program is using.',
  ),
  system(
    3010,
    'ERROR_SUCCESS_REBOOT_REQUIRED',
    'restart',
    'This is no failure: the change was made, and it takes effect after a restart.',
  ),
  system(
    3017,
    'ERROR_FAIL_REBOOT_REQUIRED',
    'restart',
    'The change failed, and Windows needs a restart to undo what was done.',
  ),
  system(
    12002,
    'ERROR_INTERNET_TIMEOUT',
    'network',
    'A request to a website or a server took too long and gave up.',
  ),
  system(
    12007,
    'ERROR_INTERNET_NAME_NOT_RESOLVED',
    'network',
    'The name of a website or server could not be looked up: a problem with the connection, with the name servers (DNS) or with a proxy.',
  ),
  system(
    12029,
    'ERROR_INTERNET_CANNOT_CONNECT',
    'network',
    'The attempt to connect to a website or a server failed.',
  ),
  system(
    12030,
    'ERROR_INTERNET_CONNECTION_ABORTED',
    'network',
    'The connection with a website or a server was ended.',
  ),
  system(
    14098,
    'ERROR_SXS_COMPONENT_STORE_CORRUPT',
    'update',
    'The part of Windows that keeps the files of its updates (the component store) is damaged or inconsistent. The usual repair is "DISM /Online /Cleanup-Image /RestoreHealth" and then "sfc /scannow", in an administrator terminal.',
  ),
];

/** The general codes of components (HRESULT) that are no system error wrapped in 0x8007. */
const GENERAL_ERRORS: readonly ErrorEntry[] = [
  general(
    0x80004001,
    'E_NOTIMPL',
    'bad-request',
    'A program asked for a function that is not implemented.',
  ),
  general(
    0x80004002,
    'E_NOINTERFACE',
    'bad-request',
    'A program asked a component for something that it does not offer: the program and the component do not match (a damaged or mixed-up installation).',
  ),
  general(
    0x80004003,
    'E_POINTER',
    'bad-request',
    'A program used something that does not exist: a fault inside a program.',
  ),
  general(0x80004004, 'E_ABORT', 'cancelled', 'The operation was stopped.'),
  general(
    0x80004005,
    'E_FAIL',
    'unspecified',
    'Unspecified error: Windows says that something failed, and gives no reason.',
  ),
  general(
    0x8000ffff,
    'E_UNEXPECTED',
    'unspecified',
    'A catastrophic failure, in the words of Windows: something happened that nothing expected.',
  ),
  general(
    0x80040154,
    'REGDB_E_CLASSNOTREG',
    'missing',
    'A program needs a component that is not registered: a part of a program that was not installed correctly, or has been removed.',
  ),
  general(
    0x800401f0,
    'CO_E_NOTINITIALIZED',
    'bad-request',
    'A program used a part of Windows (COM) before it was started: a fault inside a program.',
  ),
];

/** The names of HRESULTs that are a system error wrapped in 0x8007: the error is the one of the table, and the name is the one that a program shows. */
const WRAPPED_NAMES: Readonly<Record<string, number>> = {
  E_ACCESSDENIED: 5,
  E_OUTOFMEMORY: 14,
  E_INVALIDARG: 87,
};

/** What a program reports when the kernel says no: the status that a crash of a program shows ("exception code 0xc0000005"). */
const STATUS_ERRORS: readonly ErrorEntry[] = [
  status(
    0xc0000001,
    'STATUS_UNSUCCESSFUL',
    'unspecified',
    'The operation was unsuccessful, and the kernel says no more of it.',
  ),
  status(
    0xc0000005,
    'STATUS_ACCESS_VIOLATION',
    'crash',
    'A program touched memory that it must not, and Windows stopped it. It is the most common crash of a program: a fault in the program, or in a driver or add-on that it loaded.',
  ),
  status(
    0xc0000006,
    'STATUS_IN_PAGE_ERROR',
    'device',
    'Windows could not read data that it needed into memory, from the drive or from the paging file: a sign of a failing drive, a bad cable or bad memory.',
  ),
  status(
    0xc000001d,
    'STATUS_ILLEGAL_INSTRUCTION',
    'crash',
    'A program ran an instruction that the processor does not have or does not allow: the program is built for another processor, or it is damaged.',
  ),
  status(
    0xc0000017,
    'STATUS_NO_MEMORY',
    'memory',
    'There was not enough memory, or room in the paging file, to finish what was asked.',
  ),
  status(
    0xc0000022,
    'STATUS_ACCESS_DENIED',
    'permission',
    'A program asked for access to something that it is not allowed to use.',
  ),
  status(
    0xc0000043,
    'STATUS_SHARING_VIOLATION',
    'in-use',
    'Another program is using the file, so this one cannot open it.',
  ),
  status(
    0xc000007b,
    'STATUS_INVALID_IMAGE_FORMAT',
    'format',
    'The program, or a file that it needs, is the wrong kind for this PC (a 32-bit program that loads a 64-bit file, or the other way round) or is damaged. This is the "application was unable to start correctly (0xc000007b)" message.',
  ),
  status(
    0xc0000094,
    'STATUS_INTEGER_DIVIDE_BY_ZERO',
    'crash',
    'A program divided a number by zero: a fault in the program.',
  ),
  status(
    0xc000009a,
    'STATUS_INSUFFICIENT_RESOURCES',
    'memory',
    'Windows ran short of a resource that it needs to finish what was asked.',
  ),
  status(
    0xc000009c,
    'STATUS_DEVICE_DATA_ERROR',
    'device',
    'A drive has bad blocks (damaged places) that it cannot read.',
  ),
  status(
    0xc00000fd,
    'STATUS_STACK_OVERFLOW',
    'crash',
    'A program used up the room that it has for its working data (its stack): a fault in the program.',
  ),
  status(
    0xc000012f,
    'STATUS_INVALID_IMAGE_NOT_MZ',
    'format',
    'A file that Windows was asked to run as a program does not have the shape of one: it is damaged or incomplete.',
  ),
  status(
    0xc0000135,
    'STATUS_DLL_NOT_FOUND',
    'missing',
    'A program cannot start because a file that it needs (a DLL) is missing: reinstall the program, or install the runtime that it needs.',
  ),
  status(
    0xc0000142,
    'STATUS_DLL_INIT_FAILED',
    'crash',
    'A file that a program needs (a DLL) could not be started, so the program stopped: often files that do not match, or a security program that blocks one of them.',
  ),
  status(
    0xc0000221,
    'STATUS_IMAGE_CHECKSUM_MISMATCH',
    'file-damaged',
    'A file that a program needs looks damaged: its check does not match.',
  ),
  status(
    0xc000021a,
    'STATUS_SYSTEM_PROCESS_TERMINATED',
    'crash',
    'A part of Windows that it cannot run without (such as the sign-in process) ended unexpectedly, and Windows stopped with a blue screen: a damaged system file, or a driver or an update that does not agree with Windows.',
  ),
  status(
    0xc0000374,
    'STATUS_HEAP_CORRUPTION',
    'crash',
    'A program damaged its own memory (its heap) and stopped: a fault in the program, or in something that it loaded.',
  ),
  status(
    0xc0000409,
    'STATUS_STACK_BUFFER_OVERRUN',
    'crash',
    'A program stopped itself on purpose because it found something that it could not go on with (what Windows calls a fail-fast stop). Damaged memory of the program is one of the reasons; there are others, and the code alone does not say which. It is a fault in the program, or in something that it loaded.',
  ),
  status(
    0xc0000428,
    'STATUS_INVALID_IMAGE_HASH',
    'security',
    'Windows does not trust the digital signature of a file (a driver or a program): the file may be damaged, changed, or not made for this version of Windows.',
  ),
];

/** The errors of Windows Update and of the servicing that installs updates and features. */
const UPDATE_ERRORS: readonly ErrorEntry[] = [
  updating(
    0x80240016,
    'WU_E_INSTALL_NOT_ALLOWED',
    'restart',
    'An update could not be installed because another installation is running, or because Windows is waiting for a restart.',
  ),
  updating(
    0x80240017,
    'WU_E_NOT_APPLICABLE',
    'update',
    'Nothing was done because no update applies to this PC.',
  ),
  updating(
    0x8024001e,
    'WU_E_SERVICE_STOP',
    'update',
    'An update did not finish because Windows was shutting down, or the Windows Update service was stopped.',
  ),
  updating(0x80240034, 'WU_E_DOWNLOAD_FAILED', 'update', 'An update could not be downloaded.'),
  updating(
    0x8024200b,
    'WU_E_UH_INSTALLERFAILURE',
    'update',
    'The installer of an update failed to install it.',
  ),
  updating(
    0x8024401c,
    'WU_E_PT_HTTP_STATUS_REQUEST_TIMEOUT',
    'network',
    'The server of Windows Update did not answer in time.',
  ),
  updating(
    0x8024402c,
    'WU_E_PT_WINHTTP_NAME_NOT_RESOLVED',
    'network',
    'Windows Update could not look up the name of its server: a problem with the connection, with the name servers (DNS) or with a proxy.',
  ),
  updating(
    0x80244022,
    'WU_E_PT_HTTP_STATUS_SERVICE_UNAVAIL',
    'network',
    'The server of Windows Update is busy or unavailable at the moment: try again later.',
  ),
  updating(
    0x80248007,
    'WU_E_DS_NODATA',
    'update',
    'Windows Update is missing information that it keeps on this PC: its local data may be damaged.',
  ),
  updating(
    0x800f081f,
    'CBS_E_SOURCE_MISSING',
    'update',
    'Windows could not find the files that it needs to install an update or a feature (such as .NET 3.5), or to repair itself.',
  ),
  updating(
    0x800f0922,
    'CBS_E_INSTALLERS_FAILED',
    'update',
    'Windows could not finish installing an update. This code does not say why.',
  ),
];

export const ERRORS: readonly ErrorEntry[] = [
  ...SYSTEM_ERRORS,
  ...GENERAL_ERRORS,
  ...STATUS_ERRORS,
  ...UPDATE_ERRORS,
];

const bySpaceAndCode = new Map<string, ErrorEntry>(
  ERRORS.map((entry) => [`${entry.space}:${entry.code.toString()}`, entry] as const),
);

/** The entry of a system error number. */
export function systemError(code: number): ErrorEntry | undefined {
  return bySpaceAndCode.get(`win32:${code.toString()}`);
}

const byName = new Map<string, ErrorEntry | StopCode>([
  ...ERRORS.map((entry) => [entry.name, entry] as const),
  ...STOP_CODES.map((stop) => [stop.name, stop] as const),
]);

/** How a code is shown: "0x80070005". */
export const hexOf = (value: number): string =>
  `0x${value.toString(16).toUpperCase().padStart(8, '0')}`;

/** What a pair of the table of the System log is about, for a person. */
export const EVENT_WORDS: Readonly<Record<EventArea, string>> = {
  shutdown:
    'Windows recorded that the PC was not shut down the way that it should be: a power cut, a crash, a freeze that ended with the power button, or a blue screen leaves this behind. The record does not say which.',
  bugcheck:
    'Windows recorded a blue screen, with its stop code: Windows stopped because something went wrong that it could not go on with.',
  disk: 'Windows logged a sign of a failing drive: a bad block, a controller error, a failure that the drive predicts, a read or write of the drive that failed, or a damaged file system. Back up your files.',
  retries:
    'A drive had to retry or be reset. A few are normal, after the PC sleeps or with a loose cable; many mean that the drive, its cable or the driver of its controller is struggling.',
  hardware:
    'The hardware reported an error. At the level warning it corrected it by itself; at the level error or critical it could not.',
  display:
    'The graphics driver stopped answering and was reset by Windows: the screen goes dark for a moment when it happens.',
  memory:
    'Windows warned that it was running out of virtual memory (the memory and the paging file together).',
  throttle:
    'The firmware held the processor below its full speed: heat, the power mode or a limit of power can cause it.',
  update: 'A Windows update failed to download or to install.',
};

/** The tool of the doctor that counts an area of the System log. */
const EVENT_TOOL = 'check_events';

/** What a query came to: a code that was found, a number that could be two things, a shape that is not in the table, an event of the System log, or nothing that is a code. */
export type ErrorLookup =
  | { kind: 'found'; entry: ErrorEntry; via?: number }
  | { kind: 'stop'; stop: StopCode }
  | { kind: 'ambiguous'; entry: ErrorEntry; stop: StopCode }
  | { kind: 'event'; provider: string; id: number; area: EventArea }
  | { kind: 'shape'; value: number; wraps?: number }
  | { kind: 'name-unknown' }
  | { kind: 'none' };

/** What a code that is not in the table may still say of itself: where it comes from (its facility, as the top of the number says). */
export function shapeOf(value: number): string {
  const top = value >>> 16;
  if (value >>> 0 !== value) return 'a number that is no error code';
  if (top === 0x8007) return 'a system error of Windows, as a program reports it';
  if (top === 0x8024) return 'a Windows Update error';
  if (top === 0x800f) return 'an error of the servicing that installs updates and features';
  if ((value & 0xc0000000) >>> 0 === 0xc0000000) {
    // The same two bits are on an HRESULT of a component: the facility tells them apart, and one that is not known is not named.
    const facility = (value >>> 16) & 0x0fff;
    if (facility === 0)
      return 'a status of the Windows kernel (NTSTATUS), the kind that a crash of a program shows';
    if (facility === 0x00d)
      return 'an error of Windows Media or Media Foundation, which play and record sound and video';
    return 'an error code of a Windows component';
  }
  if (top === 0x8004) return 'an error that a Windows component or a program defines for itself';
  if (top === 0x8000 || top === 0x8001 || top === 0x8002 || top === 0x8003)
    return 'a general error code of a Windows component (HRESULT)';
  if ((value & 0x80000000) >>> 0 === 0x80000000) return 'an error code of Windows (HRESULT)';
  return 'a number that Windows or a program uses as a code';
}

/** The words that say what is known of a code that is not in the table. */
function unknownWords(value: number, wraps: number | undefined): string {
  if (wraps !== undefined) {
    return `${hexOf(value)} is ${shapeOf(value)}: it wraps the system error ${wraps.toString()}, which I have no words for.`;
  }
  return `${hexOf(value)} is ${shapeOf(value)}, and I have no words for it.`;
}

const GUESS =
  'I have no words for this one. If you explain it from what you know of it, say that it is from general knowledge and a guess for this PC.';

/** The wording that is shared by every answer that was found: what a code says is what Windows could not do, and never why it happened on this PC. */
const HONEST = 'The code says what Windows could not do, and not why it happened on this PC.';

const SPACE_WORDS: Readonly<Record<ErrorSpace, string>> = {
  win32: 'a system error of Windows',
  hresult: 'a general error code of Windows (an HRESULT)',
  ntstatus: 'a status of the Windows kernel (the kind that a crash of a program shows)',
  update: 'an error of Windows Update or of the servicing that installs updates',
};

function toolLine(kind: ErrorClass): string {
  const tool = CLASS_TOOL[kind];
  return tool === undefined ? '' : ` If the user wants, ${tool} can look into it on this PC.`;
}

/** The words for an entry that was found, with the code that it was asked as when that is a system error that an HRESULT wraps. */
function wordsOf(entry: ErrorEntry, via: number | undefined): string {
  const head =
    via !== undefined
      ? `${hexOf(via)} is the system error ${entry.code.toString()}, ${entry.name}, as a program reports it.`
      : entry.space === 'win32'
        ? `The system error ${entry.code.toString()} (${hexOf(entry.code)}) is ${entry.name}.`
        : `${hexOf(entry.code)} is ${entry.name}, ${SPACE_WORDS[entry.space]}.`;
  return `${head} ${entry.words} What to try first: ${CLASS_ADVICE[entry.kind]}${toolLine(entry.kind)} ${HONEST}`;
}

function stopWords(stop: StopCode): string {
  return `The stop code ${stop.code} (${stop.name}) is the code of a blue screen. ${stop.words} What to try first: ${CAUSE_ADVICE[stop.cause]} If the user wants, ${EVENT_TOOL} can count the blue screens that Windows recorded on this PC. ${HONEST}`;
}

export interface ErrorExplanation {
  /** What the model is told, to say to the user. */
  text: string;
  /** One sentence for a voice. */
  speech: string;
  /** What the step says of itself: a name from the table, never a word of the user. */
  note: string;
  /** Whether the table had words for it. */
  known: boolean;
}

const NOT_A_CODE: ErrorExplanation = {
  text: 'That does not look like an error code that I know how to look up. I can explain a code such as 0x80070005, an error number such as 1603, the name of an error such as ERROR_ACCESS_DENIED or DPC_WATCHDOG_VIOLATION, a stop code of a blue screen, or an event of the system log such as "event 41 Kernel-Power". Ask the user for the code as it is written on the screen.',
  speech: 'I need the error code as it is written on the screen.',
  note: 'No error code to look up',
  known: false,
};

/** The longest sentence that a voice says of a code: a long one is cut at the last pause (a comma, a colon or a semicolon) that comes before it, so that what is said is a sentence. */
const SPOKEN_MAX = 150;

/** A short sentence of an explanation, for a voice: the first one, cut at a pause when it is long. */
function firstSentence(text: string): string {
  const end = text.search(/[.!?](\s|$)/);
  const sentence = end < 0 ? text : text.slice(0, end + 1);
  if (sentence.length <= SPOKEN_MAX) return sentence;
  const pause = Math.max(
    sentence.lastIndexOf(',', SPOKEN_MAX),
    sentence.lastIndexOf(':', SPOKEN_MAX),
    sentence.lastIndexOf(';', SPOKEN_MAX),
  );
  const cut = pause > 30 ? pause : sentence.lastIndexOf(' ', SPOKEN_MAX);
  return `${sentence.slice(0, cut).replace(/[\s,:;]+$/, '')}.`;
}

/** What was found in the words of a user: the thing to look up. `decimal` is a number that was written in decimal, as an error number is (a system error), and not as a code in hex. */
export type ErrorQuery =
  | { kind: 'value'; value: number; decimal: boolean }
  | { kind: 'name'; name: string }
  | { kind: 'event'; provider: string; id: number };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The providers of the table as they are said ("Kernel-Power", or with the "Microsoft-Windows-" that Event Viewer shows in front): whole words, whatever the case. */
const PROVIDER_WORDS: ReadonlyArray<{ provider: string; every: RegExp }> = WATCHED_PROVIDERS.map(
  (watched) => {
    const full = watched.provider.toLowerCase();
    const short = full.replace(/^microsoft-windows-/, '');
    return {
      provider: watched.provider,
      every: new RegExp(
        `(?:^|[^a-z0-9])(?:${escapeRegExp(full)}|${escapeRegExp(short)})(?![a-z0-9])`,
        'g',
      ),
    };
  },
);

/** How many words after the id, and before the word "event", a provider may stand to be the one of that event. */
const PROVIDER_AFTER = 6;
const PROVIDER_BEFORE = 3;

const words = (part: string): string[] => part.split(/\s+/).filter((word) => word !== '');

/** The provider in these words that stands nearest to the event, and how many words stand between them: the words before the event, or after it. */
function nearestProvider(
  side: readonly string[],
  before: boolean,
): { provider: string; distance: number } | undefined {
  const said = side.join(' ');
  let best: { provider: string; distance: number } | undefined;
  for (const one of PROVIDER_WORDS) {
    for (const match of said.matchAll(one.every)) {
      const between = before
        ? said.slice(match.index + match[0].length)
        : said.slice(0, match.index);
      const distance = words(between).length;
      if (best === undefined || distance < best.distance)
        best = { provider: one.provider, distance };
    }
  }
  return best;
}

/** The provider of an event, from the words on each side of it: the nearest one, the one before it when two are as near. */
function providerBeside(before: string, after: string): string | undefined {
  const sides = [
    nearestProvider(words(before).slice(-PROVIDER_BEFORE), true),
    nearestProvider(words(after).slice(0, PROVIDER_AFTER), false),
  ].filter((side) => side !== undefined);
  return sides.sort((a, b) => a.distance - b.distance)[0]?.provider;
}

/** Where a sentence ends: a full stop, a question or exclamation mark or a semicolon that is followed by a blank or by nothing. */
const SENTENCE_END = /[.!?;](?=\s|$)/;

/**
 * The event that the words name: the number that is written with "event" ("event 41", "event id: 7", "disk 7 event"), and the provider beside it, in the same sentence when one is
 * there. A number somewhere else in a text that has the word "event" and a word like "disk" in it is no event: it may be the error that is asked about.
 */
function eventIn(text: string): ErrorQuery | null {
  const written = [
    ...text.matchAll(/\bevent(?:\s*id)?\s*[:#]?\s*(\d{1,5})(?![0-9a-z])/g),
    ...text.matchAll(/(?<![0-9a-z.])(\d{1,5})\s+event\b/g),
  ];
  for (const match of written) {
    const id = Number(match[1]);
    if (id < 1 || id > 65_535) continue;
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    const provider =
      providerBeside(before.split(SENTENCE_END).at(-1) ?? '', after.split(SENTENCE_END)[0] ?? '') ??
      providerBeside(before, after);
    if (provider !== undefined) return { kind: 'event', provider, id };
  }
  return null;
}

/**
 * What the user asks about, from the words that were given, the first of these that is there: an event of the System log (the word "event", a provider of the table and its id: "event 41
 * Kernel-Power"), a value in hex ("0x80070005", or eight hex digits alone), the name of an error that the table has, a whole code in decimal ("-2147024891", as a log or a script writes an
 * HRESULT), or an error number ("error 1603": a system error). Nothing else is read out of the words: a text that holds none of these is no code.
 */
export function parseErrorQuery(raw: unknown): ErrorQuery | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().toLowerCase();
  if (text.length === 0 || text.length > 160) return null;

  if (/\bevent\b/.test(text)) {
    const event = eventIn(text);
    if (event !== null) return event;
  }

  const hex = /(?:^|[^0-9a-z_])0x([0-9a-f]{1,8})(?![0-9a-z])/.exec(text);
  if (hex?.[1] !== undefined) {
    return { kind: 'value', value: Number.parseInt(hex[1], 16), decimal: false };
  }
  // Eight hex digits that start as a failure does ("80070005") or have a letter among them ("0000007e", as a dump writes a stop code), or that the words call a stop code ("00000133");
  // other eight decimal digits are a number.
  const long =
    /(?:^|[^0-9a-z_])(?=[89a-f]|\d*[a-f])([0-9a-f]{8})(?![0-9a-z])/.exec(text) ??
    /\b(?:stop ?code|bug ?check(?: code)?|blue screen(?: code)?|bsod)\s*[:#]?\s*([0-9]{8})(?![0-9a-z])/.exec(
      text,
    );
  if (long?.[1] !== undefined) {
    return { kind: 'value', value: Number.parseInt(long[1], 16), decimal: false };
  }

  for (const word of text.match(/[a-z][a-z0-9_]{4,63}/g) ?? []) {
    const name = word.toUpperCase();
    if (byName.has(name) || WRAPPED_NAMES[name] !== undefined) return { kind: 'name', name };
  }

  const signed = /(?:^|[^0-9a-z_])(-?\d{9,10})(?![0-9a-z])/.exec(text);
  if (signed?.[1] !== undefined) {
    const number = Number(signed[1]);
    if (number >= -2_147_483_648 && number <= 4_294_967_295) {
      return { kind: 'value', value: number >>> 0, decimal: false };
    }
  }
  const number =
    /(?:^|[^0-9a-z_])(?:error|errors|code|errno|errorlevel|status)\s*(?:code|number|no\.?)?\s*[:#=]?\s*(\d{1,5})(?![0-9a-z])/.exec(
      text,
    ) ?? /^(\d{1,5})$/.exec(text);
  if (number?.[1] !== undefined) return { kind: 'value', value: Number(number[1]), decimal: true };
  return null;
}

/**
 * What the table says of a number. A small number in decimal is a system error, and nothing else (a stop code is only ever written in hex). A value in hex is looked up as it is (the
 * status of the kernel, the general code, the error of an update), as the system error that a 0x8007 wraps, or as a stop code; and a small one that is both a system error and a stop code
 * is told as the two things that it is.
 */
export function lookupValue(value: number, decimal: boolean): ErrorLookup {
  if (decimal && value <= 0xffff) {
    const entry = systemError(value);
    return entry === undefined ? { kind: 'shape', value } : { kind: 'found', entry };
  }
  const exact =
    bySpaceAndCode.get(`ntstatus:${value.toString()}`) ??
    bySpaceAndCode.get(`hresult:${value.toString()}`) ??
    bySpaceAndCode.get(`update:${value.toString()}`);
  if (exact !== undefined) return { kind: 'found', entry: exact };
  if (value >>> 16 === 0x8007) {
    const wrapped = value & 0xffff;
    const entry = systemError(wrapped);
    return entry === undefined
      ? { kind: 'shape', value, wraps: wrapped }
      : { kind: 'found', entry, via: value };
  }
  const stop = stopCodeOf(`0x${value.toString(16)}`);
  const entry = value <= 0xffff ? systemError(value) : undefined;
  if (entry !== undefined && stop !== null) return { kind: 'ambiguous', entry, stop };
  if (entry !== undefined) return { kind: 'found', entry };
  if (stop !== null) return { kind: 'stop', stop };
  return { kind: 'shape', value };
}

/** What the table says of a name. */
export function lookupName(name: string): ErrorLookup {
  const wrapped = WRAPPED_NAMES[name];
  if (wrapped !== undefined) {
    const entry = systemError(wrapped);
    return entry === undefined ? { kind: 'name-unknown' } : { kind: 'found', entry };
  }
  const known = byName.get(name);
  if (known === undefined) return { kind: 'name-unknown' };
  return 'space' in known ? { kind: 'found', entry: known } : { kind: 'stop', stop: known };
}

/** What the table says of an event of the System log: only a pair of the table, and what the area of it is. */
export function lookupEvent(provider: string, id: number): ErrorLookup {
  const event = watchedEvent(provider, id);
  return event === undefined ? { kind: 'none' } : { kind: 'event', provider, id, area: event.area };
}

/** The words for what was looked up. */
export function explainLookup(lookup: ErrorLookup): ErrorExplanation {
  switch (lookup.kind) {
    case 'found': {
      const text = wordsOf(lookup.entry, lookup.via);
      return {
        text,
        speech: `${lookup.entry.name}. ${firstSentence(lookup.entry.words)}`,
        note: lookup.entry.name,
        known: true,
      };
    }
    case 'stop':
      return {
        text: stopWords(lookup.stop),
        speech: `${lookup.stop.name}, a blue screen. ${firstSentence(lookup.stop.words)}`,
        note: lookup.stop.name,
        known: true,
      };
    case 'ambiguous': {
      const text = `${hexOf(lookup.entry.code)} is two things, and which one it is depends on where it was seen. On a blue screen it is the stop code ${lookup.stop.name}: ${lookup.stop.words} In a message from a program, an installer or an update it is the system error ${lookup.entry.code.toString()}, ${lookup.entry.name}: ${lookup.entry.words} Ask the user where they saw it, and then explain only that one. ${HONEST}`;
      return {
        text,
        speech: `That code is two things: a blue screen stop code, or a Windows error. Where did you see it?`,
        note: `${lookup.stop.name} or ${lookup.entry.name}`,
        known: true,
      };
    }
    case 'event': {
      const words = EVENT_WORDS[lookup.area];
      const name = lookup.provider.replace(/^Microsoft-Windows-/, '');
      return {
        text: `Event ${lookup.id.toString()} of ${name} in the System log of Windows: ${words} The PC doctor counts these in the last 7 days (${EVENT_TOOL}) if you want it. It is a record that Windows wrote, and is evidence of what happened in the past, not proof of what is wrong now.`,
        speech: `Event ${lookup.id.toString()} of ${name}. ${firstSentence(words)}`,
        note: `${name} ${lookup.id.toString()}`,
        known: true,
      };
    }
    case 'shape':
      return {
        text: `${unknownWords(lookup.value, lookup.wraps)} ${GUESS}`,
        speech: `I have no words for ${hexOf(lookup.value)}.`,
        note: 'Code not in the table',
        known: false,
      };
    case 'name-unknown':
    case 'none':
      return NOT_A_CODE;
  }
}

/** The whole of it: from the words of a user to the words for them. */
export function explainError(raw: unknown): ErrorExplanation {
  const query = parseErrorQuery(raw);
  if (query === null) return NOT_A_CODE;
  if (query.kind === 'event') {
    const found = lookupEvent(query.provider, query.id);
    return found.kind === 'event'
      ? explainLookup(found)
      : {
          text: `Event ${query.id.toString()} of ${query.provider.replace(/^Microsoft-Windows-/, '')} is not one that the doctor looks at, so I have no words for it. ${GUESS}`,
          speech: 'I have no words for that event.',
          note: 'Event not in the table',
          known: false,
        };
  }
  if (query.kind === 'name') return explainLookup(lookupName(query.name));
  return explainLookup(lookupValue(query.value, query.decimal));
}
