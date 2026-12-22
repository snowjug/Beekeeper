/**
 * Small apps of our own for the checks on Windows: a window with one box of text, compiled on the spot by the C# compiler of the .NET Framework that every Windows has, so that each has a program name of
 * its own (a script of PowerShell would be a terminal to the rules of pasting). In the `copy` role it copies its text, in `select` it selects it, and in `paste` it writes down what is pasted into it. Once
 * its window is shown it writes an empty `<file>.shown`, and `<file>.window` says how the window stands ("Normal 10 20 480 240": state, left, top, width, height) each time it moves or changes.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type BoxRole = 'copy' | 'select' | 'paste';

const SOURCE = [
  'using System;',
  'using System.IO;',
  'using System.Text;',
  'using System.Windows.Forms;',
  '',
  'internal static class Box',
  '{',
  '    [STAThread]',
  '    private static void Main(string[] args)',
  '    {',
  '        string title = args[0];',
  '        string role = args[1];',
  '        string file = args[2];',
  '        Form form = new Form();',
  '        form.Text = title;',
  '        form.Width = 480;',
  '        form.Height = 240;',
  '        form.StartPosition = FormStartPosition.CenterScreen;',
  '        TextBox box = new TextBox();',
  '        box.Multiline = true;',
  '        box.Dock = DockStyle.Fill;',
  '        // What happened to the window, for a check that fails.',
  '        Action<string> note = delegate(string what)',
  '        {',
  '            try { File.AppendAllText(file + ".log", DateTime.Now.ToString("HH:mm:ss.fff") + " " + what + "\\r\\n"); } catch (IOException) { }',
  '        };',
  '        form.KeyPreview = true;',
  '        form.KeyDown += delegate(object sender, KeyEventArgs e) { note("key " + e.KeyData); };',
  '        form.Activated += delegate { note("activated"); box.Focus(); };',
  '        form.Deactivate += delegate { note("deactivated"); };',
  '        form.MenuStart += delegate { note("menu"); };',
  '        box.GotFocus += delegate { note("the box has the keys"); };',
  '        box.LostFocus += delegate { note("the box lost the keys"); };',
  '        box.TextChanged += delegate { note("text of " + box.TextLength); };',
  '        if (role == "paste")',
  '        {',
  '            box.TextChanged += delegate { File.WriteAllText(file, box.Text, new UTF8Encoding(false)); };',
  '        }',
  '        else',
  '        {',
  '            box.Text = File.ReadAllText(file, Encoding.UTF8);',
  '        }',
  '        form.Controls.Add(box);',
  '        EventHandler tell = delegate',
  '        {',
  '            string where = form.WindowState + " " + form.Left + " " + form.Top + " " + form.Width + " " + form.Height;',
  '            try { File.WriteAllText(file + ".window", where); } catch (IOException) { }',
  '        };',
  '        form.Resize += tell;',
  '        form.LocationChanged += tell;',
  '        form.Shown += tell;',
  '        form.Shown += delegate',
  '        {',
  '            form.Activate();',
  '            box.Focus();',
  '            box.SelectAll();',
  '            if (role == "copy") box.Copy();',
  '            File.WriteAllText(file + ".shown", "");',
  '        };',
  '        Timer timer = new Timer();',
  '        timer.Interval = 600000;',
  '        timer.Tick += delegate { form.Close(); };',
  '        timer.Start();',
  '        Application.Run(form);',
  '    }',
  '}',
].join('\r\n');

export interface BoxApps {
  /** A file in the folder of the apps: what one reads its text from, or writes what was pasted into it to. */
  file(name: string): string;
  /** What happened to the app that has this file, line by line. */
  said(file: string): string;
  /** Starts the app of this program name (without ".exe") with a window of this title. */
  start(program: string, title: string, role: BoxRole, file: string): ChildProcess;
  /** Ends the apps that were started, and no other process. */
  stopAll(): Promise<void>;
  /** `stopAll`, and removes the folder. */
  dispose(): Promise<void>;
}

/** Compiles the app once and names a copy of it after each program. Windows only. */
export function buildBoxApps(programs: readonly [string, ...string[]]): BoxApps {
  const folder = mkdtempSync(join(tmpdir(), 'beekeeper-verify-box-'));
  const source = join(folder, 'box.cs');
  writeFileSync(source, SOURCE, 'utf8');
  const [first, ...others] = programs.map((program) => join(folder, `${program}.exe`));
  const compiler = join(
    process.env['SystemRoot'] ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  const built = spawnSync(
    compiler,
    [
      '/nologo',
      '/target:winexe',
      `/out:${first ?? ''}`,
      '/reference:System.Windows.Forms.dll',
      source,
    ],
    { windowsHide: true, encoding: 'utf8', timeout: 60_000 },
  );
  if (built.status !== 0) {
    throw new Error(`The box app did not compile: ${built.stdout}${built.stderr}`);
  }
  for (const other of others) copyFileSync(first ?? '', other);
  const running: ChildProcess[] = [];
  const stopAll = async (): Promise<void> => {
    await Promise.all(
      running.splice(0).map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }),
    );
  };
  return {
    file: (name) => join(folder, name),
    said: (file) =>
      existsSync(`${file}.log`) ? readFileSync(`${file}.log`, 'utf8') : 'It noted nothing.',
    start(program, title, role, file) {
      const child = spawn(join(folder, `${program}.exe`), [title, role, file], { stdio: 'ignore' });
      running.push(child);
      return child;
    },
    stopAll,
    async dispose() {
      await stopAll();
      // The file of a program that just ended may still be held for a moment.
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    },
  };
}
