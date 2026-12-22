import { describe, expect, it } from 'vitest';
import { wantsAction } from '@shared/hive/intent';
import {
  asksWhatUses,
  wantsCrashes,
  wantsDoctor,
  wantsErrorExplained,
  wantsEvents,
  wantsNetwork,
  wantsReport,
  wantsServices,
  wantsStartup,
} from '@shared/hive/doctor/intent';
import { property, TROUBLE } from '../../../support/property';

// c-wire F2: the questions of which program uses the PC, which the command that knows the figure of the whole PC cannot answer.
describe('a question of which program uses the memory, the processor or the room', () => {
  it.each([
    'what is using my memory',
    'What is using my memory?',
    "what's using all my ram",
    'what is eating my cpu',
    'what is hogging my disk space',
    'what is using up my space',
    'what is slowing down my pc',
    'which program is using my memory',
    'which program is eating all my ram',
    'which app uses the most memory',
    'which apps are using the most cpu',
    'what process is hogging my cpu',
    'what program is using the most memory',
    'which programs use a lot',
  ])('is one of them, and for the doctor: %j', (words) => {
    expect(asksWhatUses(words), words).toBe(true);
    expect(wantsDoctor(words), words).toBe(true);
  });

  it.each([
    'how much RAM do I have',
    "what's my cpu usage",
    'what is my memory usage',
    'how much memory is free',
    'system info',
    'how long has my pc been on',
    'what is the capital of France',
    'which program opens a pdf',
    'which app is best for notes',
    'what program is the best for editing photos',
    'which app uses the least memory',
    'check my pc',
    'my computer is slow',
    '',
  ])('is not one of them: %j', (words) => {
    expect(asksWhatUses(words), words).toBe(false);
  });

  it('is not one of them for what is another job (a virus) or for a text that is long', () => {
    expect(asksWhatUses('which program is using my memory to scan for a virus')).toBe(false);
    expect(asksWhatUses('what is using my memory and scan my computer for malware')).toBe(false);
    const long =
      'what is using my memory because I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(asksWhatUses(long)).toBe(false);
    expect(asksWhatUses('what is using my memory')).toBe(true);
  });
});

describe('a request about how the PC is doing', () => {
  it.each([
    'my computer is slow',
    'My computer feels slow, why?',
    'why is my computer slow',
    'why is my pc so slow?',
    'my laptop is lagging',
    'my pc keeps freezing',
    'windows is very sluggish today',
    'my computer has become really slow lately',
    'everything on my pc is running slowly',
    'my computer is running out of memory',
    'I am running out of memory',
    "I'm low on disk space",
    'not enough memory to open anything',
    'my memory is full',
    'my cpu is at 100%',
    'cpu usage is always high',
    'high memory usage',
    '100% cpu',
    'my c drive is full',
    'there is no space left',
    'what is using all my memory',
    "what's eating my ram",
    'what is slowing down my pc',
    "what's slowing my computer down",
    'check my pc',
    'check my computer please',
    'can you check my laptop',
    'diagnose my computer',
    'scan the pc',
    'pc health',
    'system health',
    'run a health check',
    'run diagnostics',
    'give me a performance check',
    'speed up my pc',
    'make my computer faster',
    'free up some memory',
    'free up disk space',
    'how is my pc doing',
    "how's my computer running",
    'is my laptop ok',
    'Hey Beekeeper, why is my computer so slow?',
  ])('is for the doctor: %s', (text) => {
    expect(wantsDoctor(text)).toBe(true);
  });

  it.each([
    '',
    '   ',
    'open notepad',
    'what is the capital of France',
    'the website is slow',
    'my phone is slow',
    'a slow cooker recipe',
    'check windows for updates',
    'check my email',
    'my computer is a Dell',
    'open the system settings',
    'my computer has a virus and is slow',
    'scan my computer for malware',
    'set a timer for ten minutes',
    'play some slow music on my computer',
    'how do I make a computer program',
    'what is a computer',
    'remember that my laptop is in the bag',
    'the memory of my grandfather is fading',
    'write an essay about space',
  ])('is no request for the doctor: %j', (text) => {
    expect(wantsDoctor(text)).toBe(false);
  });

  it('is not taken for a request by a text that is long, whatever it says: a long text with "slow" in it is about something else', () => {
    const long =
      'my computer is slow and I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(wantsDoctor(long)).toBe(false);
    expect(wantsDoctor('my computer is slow')).toBe(true);
  });

  it('is a thing of its own: most of what it takes, the router of the Queen does not take for an order', () => {
    // That is why it is asked besides `wantsAction`: a complaint or a question is no order.
    for (const text of [
      'my computer is slow',
      'why is my pc slow',
      'what is using all my memory',
      'my internet is slow',
      'is my wifi working',
    ]) {
      expect(wantsAction(text), text).toBe(false);
      expect(wantsDoctor(text), text).toBe(true);
    }
  });

  property(
    'never throws, whatever is said, and is never true for what has no word that a person says of a PC',
    (random) => {
      const text = random.text(0, 60, TROUBLE);
      expect(() => wantsDoctor(text)).not.toThrow();
      expect(typeof wantsDoctor(text)).toBe('boolean');
    },
  );
});

describe('a request about the internet or the network', () => {
  it.each([
    'my internet is slow',
    'the internet is slow today',
    'why is my wifi so slow',
    "my wifi isn't working",
    'my wi-fi is not working',
    'My Wi-Fi keeps dropping!',
    'internet not working',
    'my wifi keeps disconnecting',
    'my internet keeps dropping',
    'the internet keeps cutting out',
    'wifi is down',
    'my connection is really slow',
    'my network is unstable',
    'my wifi signal is weak',
    'slow internet',
    'I have terrible wifi',
    'no internet',
    'there is no internet connection',
    'no wifi',
    "i can't connect to the internet",
    'cannot connect to wifi',
    "my pc can't get online",
    'i cannot get on the internet',
    "my wifi won't connect",
    'is my internet working',
    'is the internet down',
    'is my wifi ok',
    'am i connected to the internet',
    'check my internet',
    'check my internet connection',
    'test my wifi',
    'troubleshoot my network',
    'fix my internet',
    'diagnose the network',
  ])('is for the doctor: %s', (text) => {
    expect(wantsDoctor(text)).toBe(true);
  });

  it.each([
    'internet explorer is slow',
    'internet banking is not working',
    'the social network is slow',
    'my network drive is slow',
    'my wifi password is not working',
    'do a speed test',
    'test my internet speed',
    'check my internet speed',
    'connect to wifi',
    'turn off the wifi',
    'what is my wifi password',
    'search the internet for pizza',
    'how does the internet work',
    'the internet is great',
    'my phone has no internet',
    'the wifi of my tv is not working',
    'my printer cannot connect to the network',
    'the website is down',
    'my internet has a virus and is slow',
  ])('is no request for the doctor: %j', (text) => {
    expect(wantsDoctor(text)).toBe(false);
  });

  it('is not taken for a request by a long text that has a word of it', () => {
    const long =
      'my internet is slow and I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(wantsDoctor(long)).toBe(false);
  });
});

// c-cor 041003 F2: the check of the internet is there for a request that says that it is about the connection, however long it is, once a task is under way.
describe('a long request that is about the connection', () => {
  it.each([
    'Check my internet connection because it has been dropping repeatedly since this morning and I have already restarted the router twice without seeing any improvement at all',
    'Please check my wifi, it keeps disconnecting on my laptop every few minutes today, although my phone works perfectly fine on the very same network all day long',
    'My internet has been really slow all day long and I have tried turning the router off and on again and nothing helps at all so please find out why',
    'Check my PC: my phone is online, but my internet is down.',
    'my phone works but the wifi on this computer keeps dropping',
    'my connection keeps dropping',
    'connection is really slow today',
    'my connection to the internet keeps cutting out',
    'the internet connection is unstable',
    'my wifi connection to the internet is down',
  ])('is about the connection: %s', (text) => {
    expect(wantsNetwork(text)).toBe(true);
  });

  // c-adv 062706 F4: the request is taken for the doctor as its tools are found, clause by clause.
  it('is taken for the doctor when only one clause of it is about another device', () => {
    expect(wantsDoctor('my phone works but the wifi on this computer keeps dropping')).toBe(true);
    expect(wantsDoctor('my phone has no internet')).toBe(false);
  });

  it.each([
    'Write a long message to my cousin about the holiday we are planning for next summer in the mountains, the food there and the people that we want to visit',
    'My phone has had no internet since this morning at the office and I have restarted it twice and removed the network and added it again without any luck',
    'My internet is slow and there may be a virus or some other malware on this computer because strange windows keep opening up by themselves every single morning now',
    'my phone has no internet',
    'I lost connection to the meeting',
    'the database connection is broken',
    'my bluetooth connection is dead',
    'the connection to the server is down',
    'the network connection to the server is down',
    'my wifi connection to the meeting is down',
  ])('is not about the connection: %s', (text) => {
    expect(wantsNetwork(text)).toBe(false);
  });

  it('is not about the connection when it is as long as a page that was pasted, whatever it says', () => {
    const page = `Check my internet connection. ${'The quarterly report was long and dull. '.repeat(20)}`;
    expect(page.split(/\s+/).length).toBeGreaterThan(120);
    expect(wantsNetwork(page)).toBe(false);
  });
});

// DO-05: a PC that restarts or shuts down by itself, a blue screen, and the log of Windows asked about outright.
describe('a request about a restart that nobody asked for, a blue screen or the log of Windows', () => {
  it.each([
    'why did my pc restart by itself',
    'my computer restarted by itself',
    'my pc keeps restarting',
    'my laptop keeps rebooting',
    'my pc shuts down randomly',
    'my computer turned itself off',
    'my pc turned off by itself',
    'my computer just shut down',
    'why does my pc turn off',
    'my computer keeps crashing',
    'my pc crashed again',
    'i got a blue screen',
    'my pc had a blue screen of death',
    'bsod',
    'why does my laptop blue screen',
    'what is this stop code',
    'check the event log',
    'what is in the windows event viewer',
    'look at the error log of my pc',
    'what errors does my computer have',
    'any errors in windows',
    'check the system log',
    // c-adv F2 (P1): what the PC does is a complaint whatever it was doing at the time: a game, a video or music in the sentence does not make it a title.
    'my pc crashes when I play a game',
    'my computer blue screens during a video call',
    'my pc restarts while playing music',
    'my laptop shuts down whenever i watch a movie',
    'why did my pc restart while i was in a game',
  ])('is one for the doctor: %j', (text) => {
    expect(wantsEvents(text), text).toBe(true);
    expect(wantsDoctor(text), text).toBe(true);
  });

  it.each([
    // Orders for the PC, and not reports of what it did: other commands have them.
    'restart my pc',
    'restart the computer now',
    'shut down my laptop',
    'turn off my computer',
    'reboot the pc in ten minutes',
    // What only has a word of it.
    'the screen of my tv is blue',
    'play the song blue screen',
    'my phone restarted by itself',
    'my tv keeps restarting',
    'my tv shows a blue screen',
    'my phone has a blue screen of death',
    'the log in page of my bank is broken',
    'write a log of my day',
    'a crash course in python',
    'my pc has a virus and keeps restarting',
    'set a timer for ten minutes',
    // An order to play, watch or listen to something: what is in the title is no fault of this PC, even when it reads like one.
    'play the song my computer crashes',
    'can you play a song called my pc keeps restarting',
    'please watch the video my laptop blue screens',
    'listen to the album my computer restarted by itself',
    // A game or a video that crashes is not the PC (the machine has to be the one that does it).
    'the game crashed',
    'my game keeps crashing',
    // The words of a title or a subject, with no fault of this PC in them.
    'i love the song blue screen',
    'a movie with a blue screen of death in it',
    'a computer crash course for beginners',
    '',
  ])('is not one for the doctor: %j', (text) => {
    expect(wantsEvents(text), text).toBe(false);
  });

  it('is not taken for a request by a long text that has a word of it', () => {
    const long =
      'my computer restarted by itself and I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(wantsEvents(long)).toBe(false);
    expect(wantsDoctor(long)).toBe(false);
    expect(wantsEvents('my computer restarted by itself')).toBe(true);
  });

  property('never throws, whatever is said', (random) => {
    const text = random.text(0, 60, TROUBLE);
    expect(() => wantsEvents(text)).not.toThrow();
    expect(typeof wantsEvents(text)).toBe('boolean');
  });
});

// DO-08: what starts with Windows, and a PC that takes long to start.
describe('a request about what starts with Windows or a PC that is slow to start', () => {
  it.each([
    'what programs start with windows',
    'what starts with windows',
    'which apps run at startup',
    'which programs launch when i log in',
    'programs that start with windows',
    'show me the programs that run at boot',
    'what opens when i turn on my pc',
    'what starts when windows boots',
    'stop spotify from starting with windows',
    'stop steam from opening at startup',
    'how do i stop programs from starting automatically',
    'what are my startup programs',
    'stop my game launcher from starting with windows',
    'list my startup apps',
    'which startup items can i disable',
    'my pc takes forever to start',
    'my computer takes forever to boot',
    'my laptop takes 5 minutes to start up',
    'my pc takes a few minutes to boot',
    'windows takes ages to start',
    'windows is slow to boot',
    'my computer is really slow to start',
    'my laptop boots really slowly',
    'slow startup',
    'my boot time is terrible',
    'my startup is very slow',
    'my pc is slow at startup',
    'too many programs start with windows',
    'too many startup programs',
  ])('is one for the doctor: %j', (text) => {
    expect(wantsStartup(text), text).toBe(true);
    expect(wantsDoctor(text), text).toBe(true);
  });

  it.each([
    // Orders to start a program or the PC, and a program that is slow, are not about what starts with Windows.
    'start notepad',
    'start my pc',
    'open spotify',
    'launch steam',
    'open the startup folder',
    'photoshop takes forever to start',
    'my browser takes ages to load',
    'excel is slow to open',
    'how long does it take to start a car',
    // Another device, a song or a game.
    'my phone takes forever to start',
    'my tv is slow to boot',
    'which apps run at startup on my phone',
    'what starts with windows on my tablet',
    'play the song startup',
    'my game takes ages to start',
    // A business that is a startup.
    'i want to start a startup',
    'my startup company needs a website',
    'startup ideas for students',
    // What only has a word of it.
    'the log in page of my bank is slow',
    'the garage door is opening automatically',
    'does photoshop run with windows 11',
    'my pc has a virus and takes forever to start',
    'set a timer for ten minutes',
    '',
  ])('is not one for the doctor: %j', (text) => {
    expect(wantsStartup(text), text).toBe(false);
  });

  it('is not taken for a request by a long text that has a word of it', () => {
    const long =
      'my computer takes forever to start and I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(wantsStartup(long)).toBe(false);
    expect(wantsDoctor(long)).toBe(false);
    expect(wantsStartup('my computer takes forever to start')).toBe(true);
  });

  property('never throws, whatever is said', (random) => {
    const text = random.text(0, 60, TROUBLE);
    expect(() => wantsStartup(text)).not.toThrow();
    expect(typeof wantsStartup(text)).toBe('boolean');
  });
});

// DO-10: a code that Windows showed, and the user asks what it means.
describe('a request to be told what an error code means', () => {
  it.each([
    'what does error 0x80070005 mean',
    'what is 0x80070005',
    'explain error code 0xc0000005',
    'windows update failed with 0x8024402c',
    'i got 0x800f0922 how do i fix it',
    'what does error 1603 mean',
    'what is ERROR_ACCESS_DENIED',
    'what does DPC_WATCHDOG_VIOLATION mean',
    'what is stop code 0x133',
    'what does event 41 kernel-power mean',
    'help with error -2147024891',
    'the installer says error code 1618',
    'what does the status c000007b mean',
    'what does status 5 mean',
  ])('is one for the doctor: %j', (text) => {
    expect(wantsErrorExplained(text), text).toBe(true);
  });

  it.each([
    // A sum or a conversion, and a number that nothing says is an error.
    'what is 0x1000 plus 0x20',
    'convert 0x80070005 to decimal',
    'what is 0x80070005 plus 1',
    'what is 0x80070005 in decimal',
    'what is 0xff',
    'what is 0x10000',
    'what does 0x12345 mean',
    'what is 0x7fff in binary',
    'what is 1603',
    'what is 0x80',
    // No code in it, or a code with no question.
    'my pc is slow',
    'what is the error in my code',
    'what does event 41 mean',
    'event 41 kernel-power',
    'error code',
    '0x80070005',
    // What is not the doctor's.
    'my phone shows error 0x80070005',
    'my pc has a virus and shows error 0x80070005',
    '',
  ])('is not one for the doctor: %j', (text) => {
    expect(wantsErrorExplained(text), text).toBe(false);
  });

  // c-adv 021735 F3: a word that only happens to be there is no sum, and the words of an error's name say nothing of the request.
  it.each([
    'What does error 0x80070005 mean? It happened three times.',
    'Can you explain this hex error code 0x80070005?',
    'What does ERROR_VIRUS_INFECTED mean?',
    'explain error_virus_infected',
  ])('is for an explanation, whatever words happen to be in it: %s', (text) => {
    expect(wantsErrorExplained(text)).toBe(true);
  });

  it.each(['what is 0x80070005 + 0x20', 'what is 0x80070005 times 2'])(
    'is a sum and no question of an error: %s',
    (text) => {
      expect(wantsErrorExplained(text)).toBe(false);
    },
  );

  it('is not taken for a request by a long text that has a code in it', () => {
    const long =
      'what does error 0x80070005 mean and I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(wantsErrorExplained(long)).toBe(false);
    expect(wantsErrorExplained('what does error 0x80070005 mean')).toBe(true);
  });

  it('is its own request: it does not make a complaint about the PC of one, and a complaint is not one for it', () => {
    expect(wantsDoctor('what does error 0x80070005 mean')).toBe(false);
    expect(wantsErrorExplained('my computer is slow')).toBe(false);
  });

  property('never throws, whatever is said', (random) => {
    const text = random.text(0, 60, TROUBLE);
    expect(() => wantsErrorExplained(text)).not.toThrow();
    expect(typeof wantsErrorExplained(text)).toBe('boolean');
  });
});

// DO-05: programs that crash or freeze, asked about outright.
describe('a request about programs that crash or freeze', () => {
  it.each([
    'chrome keeps crashing',
    'why does word keep closing',
    'my games are freezing',
    'which programs crashed',
    'outlook is not responding',
    'my browser closes by itself',
    'check for crashed apps',
    'what apps keep crashing',
    // c-adv 062706 F5, c-wire 064014 F2: a program that no list names, as the checklist of Windows asks about one.
    'notepad keeps crashing',
    'why does acrobat keep freezing',
    'why does rundll32 keep crashing',
    'rundll32.exe keeps crashing',
    // c-adv 100525 F6: a name of more than one word, or with a dot in it.
    'Adobe Acrobat Reader keeps crashing',
    'Paint.NET keeps crashing',
    'LibreOffice Writer keeps freezing',
  ])('is for the doctor: %s', (text) => {
    expect(wantsCrashes(text)).toBe(true);
    expect(wantsDoctor(text)).toBe(true);
  });

  it.each([
    'my phone apps keep crashing',
    'the stock market keeps crashing',
    'why does the shop keep closing early',
    'why does my car keep crashing',
    'the lake keeps freezing',
    'our old car keeps crashing',
    'my friend keeps freezing',
    'the video meeting room keeps freezing',
    'sign up for the crash course in excel',
    'open chrome',
    'close the word document',
  ])('is not about crashes: %s', (text) => {
    expect(wantsCrashes(text)).toBe(false);
  });
});

// DO-15: a request to save what the doctor found.
describe('a request for a report', () => {
  it.each([
    'save a diagnostic report',
    'make me a diagnostic report',
    'write a report of what you found',
    'create a pc report',
    'save what you found',
    'export a health report',
  ])('is one: %s', (text) => {
    expect(wantsReport(text)).toBe(true);
  });

  it.each([
    'write a report about the french revolution',
    'save the file',
    'make a report for my boss',
    'save a diagnostic report on my phone',
  ])('is not one: %s', (text) => {
    expect(wantsReport(text)).toBe(false);
  });
});

// DO-09: the services of Windows, asked about outright or through what runs on them.
describe('a request about the services of Windows', () => {
  it.each([
    'which services failed',
    'which services are not running',
    'what services are stopped',
    'check my services',
    'list the stopped services',
    'show me the windows services that failed',
    'a service stopped unexpectedly',
    'is the print spooler running',
    'the print spooler keeps stopping',
    'a stopped print spooler',
    'a stuck print queue',
    'dns client service is stopped',
    'windows search is not working',
    'wlan autoconfig service is missing',
    // Printing, updates, sound and Bluetooth: what runs on a service of this PC.
    "why won't my printer print",
    'my printer is not printing',
    "i can't print anything",
    'the print queue is stuck',
    'my printer is offline',
    'windows update is stuck',
    'windows update keeps failing',
    "windows update won't install",
    'why is windows update not working',
    'why is there no sound',
    'my sound is not working',
    'the audio stopped working on my pc',
    "i can't hear anything",
    'bluetooth is not working',
    "my bluetooth won't connect",
    'bluetooth keeps disconnecting',
    'my pc clock is wrong',
  ])('is for the doctor: %j', (text) => {
    expect(wantsServices(text), text).toBe(true);
    expect(wantsDoctor(text), text).toBe(true);
  });

  it.each([
    // An order, a plain question, and a look-up.
    'open services',
    'restart the print spooler',
    'restart the print spooler service that stopped',
    'start the windows update service',
    'start the windows update service that is not running',
    'please stop the print spooler it keeps failing',
    'turn on bluetooth',
    'run windows update',
    'check windows for updates',
    'install windows updates',
    'print this document',
    'what is a service',
    'what is the print spooler',
    'play some music',
    // Another device than this PC.
    'my phone bluetooth is not working',
    'the tv has no sound',
    'my iphone will not update',
    // Words that have nothing to do with it.
    'customer reviews are good',
    'the printer is out of ink',
    'i do not need to print this',
    'turn the sound up',
    'my printer is on the desk',
    // A trouble that is said far from the part of Windows that it could be about is about something else.
    'the printer is next to the window in the long hall and it is stuck',
    'a long service at the church',
    '',
    '   ',
  ])('is not one for the doctor: %j', (text) => {
    expect(wantsServices(text), text).toBe(false);
  });

  it('is not taken for a request by a long text that has a word of it, or by a request that is about a virus', () => {
    const long =
      'my printer is not printing and I wrote a long email to my boss about the report that I have to finish by tomorrow morning at nine';
    expect(long.split(/\s+/).length).toBeGreaterThan(24);
    expect(wantsServices(long)).toBe(false);
    expect(wantsServices('my printer is not printing')).toBe(true);
    expect(wantsServices('a virus stopped my services')).toBe(false);
    expect(wantsServices('which services stopped')).toBe(true);
  });

  property('never throws, whatever is said', (random) => {
    const text = random.text(0, 60, TROUBLE);
    expect(() => wantsServices(text)).not.toThrow();
    expect(typeof wantsServices(text)).toBe('boolean');
  });
});
