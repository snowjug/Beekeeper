/**
 * The services of Windows that the doctor looks at (DO-09): a closed table, by the short name that Windows gives each, and never anything of the PC's own. Nothing is read of a service that is not
 * in it, so no name of another maker's software is read, counted or told. The words of every answer are written here (what a service is for and what it matters for), never what a record or a
 * service says of itself. Held to the table of the helper script (`resources/scripts/doctor-services.ps1`) by a test.
 */

/** What a complaint is about, for a request that asks about one part of Windows. */
export const SERVICE_TOPICS = [
  'updates',
  'network',
  'sound',
  'printing',
  'security',
  'system',
  'devices',
] as const;
export type ServiceTopic = (typeof SERVICE_TOPICS)[number];

export interface KnownService {
  /** The short name that Windows gives the service (`wuauserv`): what it is asked for by, and the only name that is ever told. */
  readonly name: string;
  /** What a person calls it. */
  readonly label: string;
  /** What parts of Windows it belongs to, for a request about one of them. */
  readonly topics: readonly ServiceTopic[];
  /** A service that should be running on every Windows PC that is up. Few are: most start when they are needed and stop when they are not. */
  readonly always: boolean;
  /** What it does, as the end of a sentence that begins with its name ("Windows Update" + "downloads and installs updates for Windows."). */
  readonly purpose: string;
  /** What is lost without it, or what is worth knowing of it, in a sentence that does not claim more than is known. */
  readonly matters: string;
  /**
   * What it is told as when the service is set to Disabled: a warning where a part of everyday life stops working (updates, Wi-Fi, sound, the firewall), a note where people turn it off on
   * purpose (printing, another antivirus, Bluetooth, the clock), and nothing for what is often turned off to save the disk. The services that always run are told by their own rule.
   */
  readonly whenDisabled: 'warning' | 'note' | null;
  /** It is no fault when it is set to start by itself and is not running (another antivirus program may have turned Defender off). */
  readonly stopOk: boolean;
}

type BaseService = Omit<KnownService, 'whenDisabled' | 'stopOk'>;

const service = (
  name: string,
  label: string,
  topics: readonly ServiceTopic[],
  always: boolean,
  purpose: string,
  matters: string,
): BaseService => ({ name, label, topics, always, purpose, matters });

const WHEN_DISABLED: Readonly<Record<string, 'warning' | 'note'>> = {
  wuauserv: 'warning',
  BITS: 'warning',
  TrustedInstaller: 'warning',
  msiserver: 'warning',
  Dhcp: 'warning',
  Dnscache: 'note',
  NlaSvc: 'note',
  netprofm: 'note',
  LanmanWorkstation: 'note',
  WlanSvc: 'warning',
  Audiosrv: 'warning',
  AudioEndpointBuilder: 'warning',
  Spooler: 'note',
  mpssvc: 'warning',
  WinDefend: 'note',
  wscsvc: 'note',
  W32Time: 'note',
  bthserv: 'note',
};

/** The services that may be stopped though they are set to start by itself, without anything being wrong: another antivirus program may have turned Defender off, and people stop the other three to save the disk. */
const STOP_OK: ReadonlySet<string> = new Set(['WinDefend', 'SysMain', 'WSearch', 'DiagTrack']);

const BASE: readonly BaseService[] = [
  service(
    'RpcSs',
    'Remote Procedure Call (RPC)',
    ['system'],
    true,
    'lets the parts of Windows and the programs on this PC talk to one another.',
    'Almost nothing works without it.',
  ),
  service(
    'RpcEptMapper',
    'RPC Endpoint Mapper',
    ['system'],
    true,
    'helps programs find the part of Windows that they want to talk to.',
    'Programs and Windows services cannot find one another without it.',
  ),
  service(
    'DcomLaunch',
    'DCOM Server Process Launcher',
    ['system'],
    true,
    'starts parts of Windows and of programs when they are asked for.',
    'Many parts of Windows and many apps cannot start without it.',
  ),
  service(
    'EventLog',
    'Windows Event Log',
    ['system'],
    true,
    'keeps the log of what Windows and programs record (the one that Event Viewer shows).',
    'Without it Windows cannot write or show its log, and the doctor cannot read it.',
  ),
  service(
    'Winmgmt',
    'Windows Management Instrumentation',
    ['system'],
    true,
    'answers questions about this PC for Windows and for many tools.',
    'Task Manager details, many tools and the doctor use it to read the PC.',
  ),
  service(
    'Schedule',
    'Task Scheduler',
    ['system'],
    true,
    'runs tasks at set times and when something happens.',
    'Scheduled tasks of Windows and of programs, such as some updates, do not run without it.',
  ),
  service(
    'ProfSvc',
    'User Profile Service',
    ['system'],
    true,
    'loads and unloads your profile when you sign in and out.',
    'Signing in can fail or give a temporary profile without it.',
  ),
  service(
    'Power',
    'Power',
    ['system', 'devices'],
    true,
    'manages the power plan, sleep and the battery.',
    'Sleep, the power plan and the battery readings may not work without it.',
  ),
  service(
    'PlugPlay',
    'Plug and Play',
    ['devices', 'system'],
    true,
    'recognises hardware when it is plugged in or changed.',
    'New devices are not recognised without it.',
  ),
  service(
    'CryptSvc',
    'Cryptographic Services',
    ['updates', 'security'],
    true,
    'checks the signatures of files and keeps the certificates that Windows needs.',
    'Windows Update and installers can fail without it.',
  ),
  service(
    'BFE',
    'Base Filtering Engine',
    ['security', 'network'],
    true,
    'is the base of the Windows firewall and of VPN software.',
    'The firewall and VPN programs may not work without it.',
  ),
  service(
    'wuauserv',
    'Windows Update',
    ['updates'],
    false,
    'downloads and installs updates for Windows.',
    'No updates are found or installed without it.',
  ),
  service(
    'BITS',
    'Background Intelligent Transfer Service',
    ['updates'],
    false,
    'downloads files in the background for Windows Update and other programs.',
    'Updates may not download without it.',
  ),
  service(
    'TrustedInstaller',
    'Windows Modules Installer',
    ['updates'],
    false,
    'installs, changes and removes Windows updates and optional parts of Windows.',
    'Updates may not install without it.',
  ),
  service(
    'msiserver',
    'Windows Installer',
    ['updates'],
    false,
    'installs and removes programs that come as .msi files.',
    'Those installers fail without it.',
  ),
  service(
    'Dhcp',
    'DHCP Client',
    ['network'],
    false,
    'asks the router for the address of this PC.',
    'A PC that gets its address from the router may have no network address without it.',
  ),
  service(
    'Dnscache',
    'DNS Client',
    ['network'],
    false,
    'remembers the names of websites that were looked up.',
    'Names are still looked up without it, usually a little slower.',
  ),
  service(
    'NlaSvc',
    'Network Location Awareness',
    ['network'],
    false,
    'tells Windows and programs which network this PC is on.',
    'Programs may think that there is no network, and the firewall may use the wrong profile.',
  ),
  service(
    'netprofm',
    'Network List Service',
    ['network'],
    false,
    'keeps a list of the networks that this PC knows.',
    'Windows may not tell when this PC is connected.',
  ),
  service(
    'LanmanWorkstation',
    'Workstation',
    ['network'],
    false,
    'connects this PC to shared folders and printers on other computers.',
    'Shared folders on other computers cannot be opened without it.',
  ),
  service(
    'WlanSvc',
    'WLAN AutoConfig',
    ['network'],
    false,
    'connects this PC to Wi-Fi networks.',
    'Wi-Fi does not connect without it. A PC with no Wi-Fi does not need it.',
  ),
  service(
    'Audiosrv',
    'Windows Audio',
    ['sound'],
    false,
    'plays the sound of this PC.',
    'There is no sound without it.',
  ),
  service(
    'AudioEndpointBuilder',
    'Windows Audio Endpoint Builder',
    ['sound'],
    false,
    'finds the speakers, headphones and microphones for Windows Audio.',
    'Sound devices may be missing without it.',
  ),
  service(
    'Spooler',
    'Print Spooler',
    ['printing'],
    false,
    'holds documents until the printer takes them.',
    'Nothing can be printed without it. Some people turn it off on purpose.',
  ),
  service(
    'mpssvc',
    'Windows Defender Firewall',
    ['security', 'network'],
    false,
    'runs the Windows firewall.',
    'The firewall does not work without it.',
  ),
  service(
    'WinDefend',
    'Microsoft Defender Antivirus Service',
    ['security'],
    false,
    'runs Microsoft Defender Antivirus.',
    'It can be off on purpose when another antivirus program is installed.',
  ),
  service(
    'wscsvc',
    'Security Center',
    ['security'],
    false,
    'tells Windows Security what the antivirus and the firewall are doing.',
    'Windows Security may not show the state of your protection without it.',
  ),
  service(
    'W32Time',
    'Windows Time',
    ['system'],
    false,
    'keeps the clock of this PC right.',
    'The clock can drift, and some websites and sign-ins fail with a wrong clock.',
  ),
  service(
    'SysMain',
    'SysMain',
    ['system'],
    false,
    'learns which programs you open and loads them early (it was called Superfetch).',
    'Some people turn it off on purpose. Programs may open a little slower without it.',
  ),
  service(
    'WSearch',
    'Windows Search',
    ['system'],
    false,
    'builds the index that makes searching for files fast.',
    'Searching for files is slower without it.',
  ),
  service(
    'DiagTrack',
    'Connected User Experiences and Telemetry',
    ['system'],
    false,
    'collects diagnostics and usage data for Microsoft.',
    'Some people turn it off on purpose. While it runs it can use some disk and network.',
  ),
  service(
    'bthserv',
    'Bluetooth Support Service',
    ['devices'],
    false,
    'connects Bluetooth devices.',
    'Bluetooth devices do not connect without it.',
  ),
];

/** The table. The order is the order in which services are told when nothing says another. */
export const SERVICES: readonly KnownService[] = BASE.map((one) => ({
  ...one,
  whenDisabled: WHEN_DISABLED[one.name] ?? null,
  stopOk: STOP_OK.has(one.name),
}));

const byName = new Map(SERVICES.map((one) => [one.name.toLowerCase(), one] as const));

/** The service of the table that has this short name (in any case), or undefined. */
export function serviceNamed(name: string): KnownService | undefined {
  return byName.get(name.toLowerCase());
}

/** The services that should be running on a Windows PC that is up. */
export const ALWAYS_SERVICES: readonly KnownService[] = SERVICES.filter((one) => one.always);

/** The services of a topic, or all of them. */
export function servicesOf(topic: ServiceTopic | 'all'): readonly KnownService[] {
  return topic === 'all' ? SERVICES : SERVICES.filter((one) => one.topics.includes(topic));
}

export interface ServiceFailureKind {
  /** The id of the record in the System log, written by the Service Control Manager. */
  readonly id: 7000 | 7001 | 7009 | 7011 | 7023 | 7024 | 7031 | 7034;
  /** Which value of the record holds the name of the service: the first for most, the second where the first is a time in milliseconds (7009 and 7011). */
  readonly at: 0 | 1;
  /** What the record says happened, in the words that follow "the service ...". */
  readonly words: string;
}

/** The records of the Service Control Manager that the doctor counts, and where the name is in each. Held to the helper script by a test. */
export const SERVICE_FAILURES: readonly ServiceFailureKind[] = [
  { id: 7000, at: 0, words: 'did not start' },
  { id: 7001, at: 0, words: 'did not start because a service that it needs did not' },
  { id: 7009, at: 1, words: 'did not answer in time when it was started' },
  { id: 7011, at: 1, words: 'did not answer a request in time' },
  { id: 7023, at: 0, words: 'ended with an error' },
  { id: 7024, at: 0, words: 'ended with an error of its own' },
  { id: 7031, at: 0, words: 'ended unexpectedly' },
  { id: 7034, at: 0, words: 'ended unexpectedly' },
];

export type ServiceFailureId = ServiceFailureKind['id'];

/** The kind of record that has this id, or undefined. */
export function failureOf(id: number): ServiceFailureKind | undefined {
  return SERVICE_FAILURES.find((one) => one.id === id);
}
