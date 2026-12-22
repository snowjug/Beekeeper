param(
  [Int64]$WindowHandle = 0,
  [int]$ProcessId = 0,
  [int]$MaxControls = 250,
  [int]$MaxTexts = 3,
  [int]$MaxTextChars = 4000,
  [int]$MaxVisits = 3000,
  [string]$CacheDir = ''
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))

# Reads ONE window through Windows UI Automation: the window whose handle and process the caller names, and no other
# (the caller got both from the window probe, and refuses a reply that is not about them). The title, the controls
# (name, kind, rectangle, state, the id that the program gives it for as long as it is there) and the words that its
# documents and edit boxes SHOW (only what is visible: the text that was scrolled out of sight is not read). A password
# box, a box whose name says it holds a secret, and a box that cannot be told from one that does (a property that it is told
# by cannot be read) is listed by its kind, its place and whether it is enabled alone: no name, no id and no words, and NOTHING
# IS READ UNDER IT, whatever lies there (a text that is its value, an edit box, a document: a name is no sign of a secret that a
# text has by its words, so that only the box that holds them can be told). That is so for every edit box and document that is
# walked to, in view or not, and with a place that can be used or not. What it costs: a page in a browser is ONE document, which
# is called by the title of the page and, as far as is known, has no label besides (its id, its help text and its label are
# empty: that is for a run on Windows to say), so that a page
# whose title says that it is about a password, a token, a secret or a recovery key is read as no content at all (the browser
# around it is read, and the reply says that part of the window was left out). A narrower rule for the document of a page, one
# that leaves its title out, cannot be made safely: a page called "Recovery key" that shows the key in a text of its own is
# exactly a document that is labelled so and holds the value in a text under it, and its title is all that labels it. The numbers
# bound what comes back: `truncated` says that the window held more controls than were read (more than the limit of
# controls, or than were visited, or the time ran out, or the depth that is gone to was reached with something under it): the
# ones near the end of the list are missing. `failed` says that a step of the walk failed (a node that could not be read, a first
# child or a next sibling that could not be asked for, a state that could not be read) or that something was left out on purpose
# (see `withheld`): controls may be missing anywhere. `stateUnread` of a control says that its state could not be read: its `state`
# is empty, which is not what a control that has none says (one that is not selected, or has nothing to switch or to open), and two
# reads are compared by the state of a control only when it was read in both. `withheld` says that something under a box that holds
# a secret, or that cannot be told from one that does, was left unread: it is told only for a box that has something under it (a
# password box has nothing under it, and is no step that failed). What is left out is no limit that was reached, and does not count
# against any.
# `textCut` says that words were left out. `titleEnd` is the title of the window when the walk was over, and null when that
# could not be read: the caller does not use such a read. `unreadable` says that Windows did not let this program read the
# window at all (a program that runs with more rights is not read by one that does not). A property whose getter fails is told by
# PowerShell as $null and not as an error (a catch is never reached for it): a flag, a number, a place or a type is never nothing
# when it is read, so what gave nothing is a read that failed. A text is read through its getter method, which fails when it cannot
# be read, since a program may give nothing for a text that it has none of (an unnamed pane): that is the empty text. Every word is
# something an app or a page chose: the caller treats it all as data. `pids` of a control, and of the words of a box, is told only when
# the node belongs to a process other than the window's (the one that the caller named), or lies under a node that does: the process
# of each such node from the window down to it, its own included, once each. A frame, a web view and a window that was put inside
# another belong to other processes: the caller judges the program of each of them as it judges a window, and leaves out what
# belongs to, or lies under, one that may not be looked at or that cannot be told. A node that does not say which process it belongs
# to is a step that failed: it is not listed, nothing under it is walked, and the read is not whole.
#
#   data: {"window":{"handle","pid","title","titleEnd","app","x","y","width","height"},
#          "controls":[{"id","name","kind","x","y","width","height","enabled","focused","state","stateUnread","nameCut","pids"?}],
#          "texts":[{"control","named","text","x","y","width","height","pids"?}], "truncated":true|false, "failed":true|false,
#          "withheld":true|false, "textCut":true|false, "unreadable":true|false}
#
# Each box that gives words says where it is (the place of the box, in the same pixels as the rest): the caller judges from it
# whether another window lies over the box, which is no business of this program.
#
# Rectangles are in the pixels of the screen (this program is made aware of the screen's scaling first, or Windows would
# hand back scaled ones), the same pixels as the window probe's. No cmdlet that changes anything is used; nothing is
# clicked, typed or set.

if ($WindowHandle -eq 0 -or $ProcessId -le 0) {
  Exit-Failure 'invalid-argument' 'A window and its process are needed.'
}

$dpiSource = @'
using System;
using System.Runtime.InteropServices;

namespace Beekeeper
{
    public static class UiDpi
    {
        [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] private static extern IntPtr GetThreadDpiAwarenessContext();
        [DllImport("user32.dll")] private static extern int GetAwarenessFromDpiAwarenessContext(IntPtr value);

        // Rectangles of other programs are asked for in the physical pixels of the monitor that they are on: this process must not
        // be scaled by Windows. What it is asked for is the awareness of every monitor, and what comes back is the awareness that it
        // has in the end (0 none, 1 of the system's scaling only, 2 of every monitor, -1 when that cannot be told), whatever the
        // call that asks for it said: it says no for a process that was made aware before, which is as it should be.
        public static int Aware()
        {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
            catch (EntryPointNotFoundException) { }
            try { return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()); }
            catch (EntryPointNotFoundException) { return -1; }
        }
    }
}
'@
$scaling = -1
try {
  Import-CachedType -Name 'UiDpi' -Source $dpiSource -CacheDir $CacheDir
  $scaling = [Beekeeper.UiDpi]::Aware()
} catch {
  Exit-Failure 'unsupported' 'The screen scaling could not be read.'
}
# A window on a monitor whose scaling is not the system's would be read in other pixels than the caller's (which it judges the
# window by): no rectangle is given for it.
if ($scaling -ne 2) {
  Exit-Failure 'unsupported' 'The screen scaling could not be read.'
}

try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
} catch {
  Exit-Failure 'unsupported' 'Windows UI Automation is not available.'
}
# Windows PowerShell does not always load the providers that make a classic control of Windows (a button, a box) what it is. Without them each is a pane whose name is the words that it holds, those of a
# password box included, and nothing says that it is one. Their table is registered by a compiled method on a thread of its own: what registers it looks at the methods that called it, and one of
# PowerShell's belongs to no type, which makes it fail with a null reference. A PC that cannot register them is read all the same: the walk takes a pane of an edit box's class for a secret box.
$proxySource = @'
using System;
using System.Threading;
using System.Windows.Automation;

namespace Beekeeper
{
    public static class UiProxies
    {
        // "registered", or what Windows answered when it could not be done.
        public static string Register()
        {
            string answer = "registered";
            Thread thread = new Thread(delegate()
            {
                try { ClientSettings.RegisterClientSideProviders(UIAutomationClientsideProviders.UIAutomationClientSideProviders.ClientSideProviderDescriptionTable); }
                catch (Exception failed) { answer = failed.ToString(); }
            });
            thread.Start();
            thread.Join();
            return answer;
        }
    }
}
'@
try {
  Add-Type -AssemblyName UIAutomationClientsideProviders
  Import-CachedType -Name 'UiProxies' -Source $proxySource -CacheDir $CacheDir -References @(
    [System.Windows.Automation.AutomationElement].Assembly.Location,
    [System.Windows.Automation.ControlType].Assembly.Location,
    [UIAutomationClientsideProviders.UIAutomationClientSideProviders].Assembly.Location
  )
  [void][Beekeeper.UiProxies]::Register()
} catch {
  $null = $_
}

$limit = [Math]::Max(1, [Math]::Min($MaxControls, 500))
$textLimit = [Math]::Max(0, [Math]::Min($MaxTexts, 5))
$charLimit = [Math]::Max(100, [Math]::Min($MaxTextChars, 20000))
$visitLimit = [Math]::Max(100, [Math]::Min($MaxVisits, 10000))
$maxDepth = 12
$maxNameChars = 300
$deadline = [DateTime]::UtcNow.AddSeconds(7)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$secretName = [System.Text.RegularExpressions.Regex]::new(
  'pass[^a-z0-9]*(word|code|phrase)|secret|(?<![a-z])(pin|cvv|cvc|otp)(?![a-z])|pin[^a-z0-9]*(code|number)|security[^a-z0-9]*code|card[^a-z0-9]*number|api[^a-z0-9]*key|token|recovery[^a-z0-9]*(key|code|phrase)|private[^a-z0-9]*key|seed[^a-z0-9]*(phrase|words?)|mnemonic|backup[^a-z0-9]*(code|key)|one[^a-z0-9]*time[^a-z0-9]*(code|pass)|verification[^a-z0-9]*code|auth(entication)?[^a-z0-9]*(code|key)|credential',
  [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::CultureInvariant)
# What cannot be seen when text is drawn, as Unicode defines it: the characters that are to be ignored (zero-width and direction
# marks, variation selectors, the fillers of Hangul and Khmer, tags), the format characters and the control characters. They are
# the very ones that the text hygiene of the caller takes out (a test holds the two to each other), written out by code point and
# in UTF-16 (a character beyond the first plane is a pair of units), so that what is taken out does not depend on the tables of
# the Windows that runs this.
$unseen = [System.Text.RegularExpressions.Regex]::new('[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u115F-\u1160\u17B4-\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB]|\uD804[\uDCBD\uDCCD]|\uD80D[\uDC30-\uDC3F]|\uD82F[\uDCA0-\uDCA3]|\uD834[\uDD73-\uDD7A]|[\uDB40-\uDB43][\uDC00-\uDFFF]')
# What sits on a letter and is no letter itself, as Unicode names it (an accent, a ring, a hook below, a stroke through it, a mark that
# encloses it, a stem of a musical sign): every character of the category M, written out by code point and in UTF-16, as what is not
# seen is, so that it does not depend on the tables of the Windows that runs this, and so that a mark beyond the first plane (a pair of
# units, which the category M of .NET does not see) is one too. A test holds this pattern to the marks of Unicode, over every code point.
$marks = [System.Text.RegularExpressions.Regex]::new('(?:[\u0300-\u036F\u0483-\u0489\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED\u0711\u0730-\u074A\u07A6-\u07B0\u07EB-\u07F3\u07FD\u0816-\u0819\u081B-\u0823\u0825-\u0827\u0829-\u082D\u0859-\u085B\u0897-\u089F\u08CA-\u08E1\u08E3-\u0903\u093A-\u093C\u093E-\u094F\u0951-\u0957\u0962\u0963\u0981-\u0983\u09BC\u09BE-\u09C4\u09C7\u09C8\u09CB-\u09CD\u09D7\u09E2\u09E3\u09FE\u0A01-\u0A03\u0A3C\u0A3E-\u0A42\u0A47\u0A48\u0A4B-\u0A4D\u0A51\u0A70\u0A71\u0A75\u0A81-\u0A83\u0ABC\u0ABE-\u0AC5\u0AC7-\u0AC9\u0ACB-\u0ACD\u0AE2\u0AE3\u0AFA-\u0AFF\u0B01-\u0B03\u0B3C\u0B3E-\u0B44\u0B47\u0B48\u0B4B-\u0B4D\u0B55-\u0B57\u0B62\u0B63\u0B82\u0BBE-\u0BC2\u0BC6-\u0BC8\u0BCA-\u0BCD\u0BD7\u0C00-\u0C04\u0C3C\u0C3E-\u0C44\u0C46-\u0C48\u0C4A-\u0C4D\u0C55\u0C56\u0C62\u0C63\u0C81-\u0C83\u0CBC\u0CBE-\u0CC4\u0CC6-\u0CC8\u0CCA-\u0CCD\u0CD5\u0CD6\u0CE2\u0CE3\u0CF3\u0D00-\u0D03\u0D3B\u0D3C\u0D3E-\u0D44\u0D46-\u0D48\u0D4A-\u0D4D\u0D57\u0D62\u0D63\u0D81-\u0D83\u0DCA\u0DCF-\u0DD4\u0DD6\u0DD8-\u0DDF\u0DF2\u0DF3\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u0EB1\u0EB4-\u0EBC\u0EC8-\u0ECE\u0F18\u0F19\u0F35\u0F37\u0F39\u0F3E\u0F3F\u0F71-\u0F84\u0F86\u0F87\u0F8D-\u0F97\u0F99-\u0FBC\u0FC6\u102B-\u103E\u1056-\u1059\u105E-\u1060\u1062-\u1064\u1067-\u106D\u1071-\u1074\u1082-\u108D\u108F\u109A-\u109D\u135D-\u135F\u1712-\u1715\u1732-\u1734\u1752\u1753\u1772\u1773\u17B4-\u17D3\u17DD\u180B-\u180D\u180F\u1885\u1886\u18A9\u1920-\u192B\u1930-\u193B\u1A17-\u1A1B\u1A55-\u1A5E\u1A60-\u1A7C\u1A7F\u1AB0-\u1ADD\u1AE0-\u1AEB\u1B00-\u1B04\u1B34-\u1B44\u1B6B-\u1B73\u1B80-\u1B82\u1BA1-\u1BAD\u1BE6-\u1BF3\u1C24-\u1C37\u1CD0-\u1CD2\u1CD4-\u1CE8\u1CED\u1CF4\u1CF7-\u1CF9\u1DC0-\u1DFF\u20D0-\u20F0\u2CEF-\u2CF1\u2D7F\u2DE0-\u2DFF\u302A-\u302F\u3099\u309A\uA66F-\uA672\uA674-\uA67D\uA69E\uA69F\uA6F0\uA6F1\uA802\uA806\uA80B\uA823-\uA827\uA82C\uA880\uA881\uA8B4-\uA8C5\uA8E0-\uA8F1\uA8FF\uA926-\uA92D\uA947-\uA953\uA980-\uA983\uA9B3-\uA9C0\uA9E5\uAA29-\uAA36\uAA43\uAA4C\uAA4D\uAA7B-\uAA7D\uAAB0\uAAB2-\uAAB4\uAAB7\uAAB8\uAABE\uAABF\uAAC1\uAAEB-\uAAEF\uAAF5\uAAF6\uABE3-\uABEA\uABEC\uABED\uFB1E\uFE00-\uFE0F\uFE20-\uFE2F]|\uD800[\uDDFD\uDEE0\uDF76-\uDF7A]|\uD802[\uDE01-\uDE03\uDE05\uDE06\uDE0C-\uDE0F\uDE38-\uDE3A\uDE3F\uDEE5\uDEE6]|\uD803[\uDD24-\uDD27\uDD69-\uDD6D\uDEAB\uDEAC\uDEFA-\uDEFF\uDF46-\uDF50\uDF82-\uDF85]|\uD804[\uDC00-\uDC02\uDC38-\uDC46\uDC70\uDC73\uDC74\uDC7F-\uDC82\uDCB0-\uDCBA\uDCC2\uDD00-\uDD02\uDD27-\uDD34\uDD45\uDD46\uDD73\uDD80-\uDD82\uDDB3-\uDDC0\uDDC9-\uDDCC\uDDCE\uDDCF\uDE2C-\uDE37\uDE3E\uDE41\uDEDF-\uDEEA\uDF00-\uDF03\uDF3B\uDF3C\uDF3E-\uDF44\uDF47\uDF48\uDF4B-\uDF4D\uDF57\uDF62\uDF63\uDF66-\uDF6C\uDF70-\uDF74\uDFB8-\uDFC0\uDFC2\uDFC5\uDFC7-\uDFCA\uDFCC-\uDFD0\uDFD2\uDFE1\uDFE2]|\uD805[\uDC35-\uDC46\uDC5E\uDCB0-\uDCC3\uDDAF-\uDDB5\uDDB8-\uDDC0\uDDDC\uDDDD\uDE30-\uDE40\uDEAB-\uDEB7\uDF1D-\uDF2B]|\uD806[\uDC2C-\uDC3A\uDD30-\uDD35\uDD37\uDD38\uDD3B-\uDD3E\uDD40\uDD42\uDD43\uDDD1-\uDDD7\uDDDA-\uDDE0\uDDE4\uDE01-\uDE0A\uDE33-\uDE39\uDE3B-\uDE3E\uDE47\uDE51-\uDE5B\uDE8A-\uDE99\uDF60-\uDF67]|\uD807[\uDC2F-\uDC36\uDC38-\uDC3F\uDC92-\uDCA7\uDCA9-\uDCB6\uDD31-\uDD36\uDD3A\uDD3C\uDD3D\uDD3F-\uDD45\uDD47\uDD8A-\uDD8E\uDD90\uDD91\uDD93-\uDD97\uDEF3-\uDEF6\uDF00\uDF01\uDF03\uDF34-\uDF3A\uDF3E-\uDF42\uDF5A]|\uD80D[\uDC40\uDC47-\uDC55]|\uD818[\uDD1E-\uDD2F]|\uD81A[\uDEF0-\uDEF4\uDF30-\uDF36]|\uD81B[\uDF4F\uDF51-\uDF87\uDF8F-\uDF92\uDFE4\uDFF0\uDFF1]|\uD82F[\uDC9D\uDC9E]|\uD833[\uDF00-\uDF2D\uDF30-\uDF46]|\uD834[\uDD65-\uDD69\uDD6D-\uDD72\uDD7B-\uDD82\uDD85-\uDD8B\uDDAA-\uDDAD\uDE42-\uDE44]|\uD836[\uDE00-\uDE36\uDE3B-\uDE6C\uDE75\uDE84\uDE9B-\uDE9F\uDEA1-\uDEAF]|\uD838[\uDC00-\uDC06\uDC08-\uDC18\uDC1B-\uDC21\uDC23\uDC24\uDC26-\uDC2A\uDC8F\uDD30-\uDD36\uDEAE\uDEEC-\uDEEF]|\uD839[\uDCEC-\uDCEF\uDDEE\uDDEF\uDEE3\uDEE6\uDEEE\uDEEF\uDEF5]|\uD83A[\uDCD0-\uDCD6\uDD44-\uDD4A]|\uDB40[\uDD00-\uDDEF])+')
# The Latin letters that carry a stroke, a bar or a hook, the small capitals and the ligatures: no normal form takes them apart into a
# letter and a mark, so each is written as the letter, or the two letters, that it is a form of (an o with a stroke is an o, the German
# sharp s is ss). Each is a code point in hex and the letters, one list with the reader (a test holds the two to each other), written by
# code point so that the file holds nothing but ASCII.
$letterForms = [System.Collections.Generic.Dictionary[string, string]]::new()
foreach ($form in '00C6=AE 00D0=D 00D8=O 00DF=ss 00E6=ae 00F0=d 00F8=o 0110=D 0111=d 0126=H 0127=h 0141=L 0142=l 014B=n 0152=OE 0153=oe 0166=T 0167=t 0180=b 0182=B 0183=b 0184=B 0189=D 018B=D 018C=d 0191=F 0192=f 0196=I 0197=I 0199=k 019A=l 019D=N 019E=n 019F=O 01A5=p 01A6=R 01AB=t 01AD=t 01AE=T 01B4=y 01B5=Z 01B6=z 01E4=G 01E5=g 0224=Z 0225=z 0237=j 023C=c 023E=T 0244=U 0246=E 0247=e 0248=J 0249=j 024C=R 024D=r 024E=Y 024F=y 0251=a 0253=b 0256=d 0257=d 025F=j 0260=g 0261=g 0262=g 0263=y 0266=h 0268=i 0269=i 026A=i 026B=l 026D=l 026F=w 0272=n 0273=n 0274=n 0275=o 027C=r 027D=r 0280=r 0282=s 0284=f 028B=u 028F=y 0290=z 0299=b 029C=h 029F=l 02A0=q 1D00=a 1D04=c 1D05=d 1D07=e 1D0A=j 1D0B=k 1D0D=m 1D0F=o 1D11=o 1D18=p 1D1B=t 1D1C=u 1D20=v 1D21=w 1D22=z 1D6E=f 1D70=n 1D72=r 1D74=s 1D75=t 1D76=z 1D7B=i 1D7C=i 1D7D=p 1D7E=u 1D83=g 1D8C=y 1E9D=f 1E9E=SS 1EFF=y 2C67=H 2C69=K 2C6B=Z 2C6C=z A730=f A731=s A740=K A74A=O A74B=o A761=w A781=l A798=F A799=f A79F=u A7AE=I A7B2=J A7B3=X A7B4=B A7C5=S A7FA=w A7FE=i AB32=e AB35=f AB3D=o AB3E=o AB47=r AB48=r AB4E=u AB52=u AB5A=y AB64=a'.Split(' ')) { $letterForms[[string][char][Convert]::ToInt32($form.Substring(0, $form.IndexOf('=')), 16)] = $form.Substring($form.IndexOf('=') + 1) }
# Where the words of a name in camel case start ("txtPin", "PINCode"): the reader holds these very patterns (a test holds the two to
# each other).
$camelLower = [System.Text.RegularExpressions.Regex]::new('([a-z0-9])([A-Z])')
$camelCapitals = [System.Text.RegularExpressions.Regex]::new('([A-Z]+)([A-Z][a-z])')
# The kinds of control that can be on, selected or open: the others are not asked about their state.
$stateKinds = @(
  'ControlType.Button', 'ControlType.CheckBox', 'ControlType.RadioButton', 'ControlType.MenuItem',
  'ControlType.TabItem', 'ControlType.ListItem', 'ControlType.TreeItem', 'ControlType.ComboBox',
  'ControlType.SplitButton', 'ControlType.DataItem')

function Get-RectJson {
  param($Rect)
  return '"x":' + [int][Math]::Round($Rect.X) + ',"y":' + [int][Math]::Round($Rect.Y) +
    ',"width":' + [int][Math]::Round($Rect.Width) + ',"height":' + [int][Math]::Round($Rect.Height)
}

function Test-UsableRect {
  param($Rect)
  if ($Rect.IsEmpty) { return $false }
  if ([double]::IsInfinity($Rect.Width) -or [double]::IsInfinity($Rect.Height)) { return $false }
  if ([double]::IsInfinity($Rect.X) -or [double]::IsInfinity($Rect.Y)) { return $false }
  return ($Rect.Width -gt 0) -and ($Rect.Height -gt 0)
}

function Cut-Text {
  param([string]$Text, [int]$Max)
  if ($null -eq $Text) { return '' }
  if ($Text.Length -gt $Max) { return $Text.Substring(0, $Max) }
  return $Text
}

# The id that the program gives a control for as long as it shows it, as text; empty when it gives none.
function Get-RuntimeId {
  param($Element)
  try {
    $parts = $Element.GetRuntimeId()
    if ($null -eq $parts -or $parts.Length -eq 0) { return '' }
    return [string]::Join('.', $parts)
  } catch { return '' }
}

# "on", "off" or "mixed" for something that can be switched, "selected" for a chosen item, "expanded" or "collapsed" for
# something that opens; empty when the control has none of these or the program does not say. PowerShell gives $null, and no
# error, for a state that cannot be read: that is no state (and not a state that is mixed, or none), and a state that cannot be
# asked for at all is the same. Both are empty, and $script:stateUnread says that a step failed.
function Get-State {
  param($Element)
  $script:stateUnread = $false
  try {
    $toggle = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) {
      $value = $toggle.Current.ToggleState
      if ($null -eq $value) { throw 'A state cannot be read.' }
      if ([string]$value -eq 'On') { return 'on' }
      if ([string]$value -eq 'Off') { return 'off' }
      return 'mixed'
    }
    $item = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$item)) {
      $selected = $item.Current.IsSelected
      if ($null -eq $selected) { throw 'A state cannot be read.' }
      if ($selected) { return 'selected' }
    }
    $folding = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$folding)) {
      $value = $folding.Current.ExpandCollapseState
      if ($null -eq $value) { throw 'A state cannot be read.' }
      if ([string]$value -eq 'Expanded') { return 'expanded' }
      if ([string]$value -eq 'Collapsed') { return 'collapsed' }
    }
  } catch { $script:stateUnread = $true }
  return ''
}

# The words that a document or an edit box SHOWS, or $null when it has none to give. The ranges that are in view are read, not the
# whole document: what was scrolled away is not on the screen, and is not what the user is looking at. A box that only gives its
# value does not say which part of it is in view (one that was scrolled shows the end of it, and the start of its value is not on
# the screen), so none of that value is read: that the box held words that were not read is told instead.
function Read-Words {
  param($Element)
  try {
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
      $builder = New-Object System.Text.StringBuilder
      foreach ($range in $pattern.GetVisibleRanges()) {
        $room = $charLimit - $builder.Length
        if ($room -le 0) { break }
        [void]$builder.Append($range.GetText($room))
        [void]$builder.Append("`n")
      }
      return $builder.ToString()
    }
    $pattern = $null
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
      # The pattern is read through its getter methods, which fail when they cannot answer: PowerShell gives $null, and no error, for
      # a property whose getter fails, which is what a box with no value gives too, so that a value that cannot be read would be
      # taken for none. One that cannot be read is told as words that were not read, as one that is there is.
      $value = $pattern.get_Current().get_Value()
      if (-not [string]::IsNullOrEmpty([string]$value)) { $script:wordsLeft = $true }
    }
  } catch { $script:wordsLeft = $true }
  return $null
}

# A name as a person reads it: what cannot be seen taken out, look-alike forms (full-width letters, ligatures) written plainly,
# what writing them plainly brought up taken out once more, the marks that sit on a letter taken off (a password with an acute on
# one of its letters is a password), the letters that carry a stroke or a hook written as the letters they are forms of, and the
# dotted capital I and the dotless i of Turkish written as the letters of a list of words (no normal form does that).
function Get-Plain {
  param([string]$Text)
  $shown = $unseen.Replace($Text, '')
  $plain = $unseen.Replace($shown.Normalize([System.Text.NormalizationForm]::FormKC), '')
  $plain = $marks.Replace($plain.Normalize([System.Text.NormalizationForm]::FormKD), '')
  foreach ($letter in $letterForms.Keys) { $plain = $plain.Replace($letter, $letterForms[$letter]) }
  return $plain.Replace([string][char]0x0130, 'I').Replace([string][char]0x0131, 'i')
}

# The words of a name in camel case written apart: "txtPin" is "txt Pin" and "PINCode" is "PIN Code".
function Split-Camel {
  param([string]$Text)
  return $camelCapitals.Replace($camelLower.Replace($Text, '$1 $2'), '$1 $2')
}

# Everything that names an edit box or a document: what it is called, the id that the program gives it, its help text and the name
# of the label that it is bound to. PowerShell gives $null, and no error, for a property whose getter fails, and a program may also
# give nothing for a text that it has none of: the two cannot be told apart by the property. Each is read through its getter
# method, which fails when it cannot be read (the box is then not known to hold no secret), and what it gives as nothing is the
# empty text.
function Get-Names {
  param($Info)
  $names = @($Info.get_Name(), $Info.get_AutomationId(), $Info.get_HelpText())
  $label = $Info.get_LabeledBy()
  if ($null -ne $label) {
    $names += $label.get_Current().get_Name()
  }
  return $names
}

# Whether an edit box or a document holds a secret, by everything that names it, as a person reads the names, over the whole name
# and not the part that is kept. What cannot be asked is a box that is left alone: it is told to hold a secret. When that is
# because a property that it is told by cannot be read, $script:secretUnread says so: that is a step that failed, and not a box
# that holds a secret.
function Test-Secret {
  param($Info)
  $script:secretUnread = $false
  try {
    $password = $Info.IsPassword
    if ($null -eq $password) {
      $script:secretUnread = $true
      return $true
    }
    if ($password) { return $true }
    $names = $null
    try { $names = Get-Names $Info } catch { }
    if ($null -eq $names) {
      $script:secretUnread = $true
      return $true
    }
    foreach ($text in $names) {
      if ([string]::IsNullOrEmpty($text)) { continue }
      $plain = Get-Plain ([string]$text)
      # As it is written, and with the words of camel case written apart (an id is rarely written with spaces).
      if ($secretName.IsMatch($plain) -or $secretName.IsMatch((Split-Camel $plain))) { return $true }
    }
    return $false
  } catch { return $true }
}

$window = $null
try { $window = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$WindowHandle) } catch { }
if ($null -eq $window) { Exit-Failure 'not-found' 'That window is gone.' }

$unreadable = $false
$title = ''
$windowRect = [System.Windows.Rect]::new(0, 0, 0, 0)
# Where the walk starts: the window itself, or the windows inside a frame that belongs to another process (see below).
$walkRoots = @($window)
try {
  # PowerShell gives $null, and no error, for a property whose getter fails: a place or a process that gave nothing is told by
  # that, and is a window that cannot be read, as if it had thrown. A name is text, which a program may give as nothing when the
  # window has none: it is read through its getter method, which fails when it cannot be read, and nothing is the empty text. A
  # window whose Current is $null gives $null for every property, and none to call a method of: the first of them tells.
  $windowInfo = $window.Current
  $windowName = $windowInfo.get_Name()
  $windowPlace = $windowInfo.BoundingRectangle
  if ($null -eq $windowPlace) { throw 'The window cannot be read.' }
  $windowProcess = $windowInfo.ProcessId
  if ($null -eq $windowProcess) { throw 'The window cannot be read.' }
  $title = $windowName
  $windowRect = $windowPlace
  if (-not (Test-UsableRect $windowRect)) { $windowRect = [System.Windows.Rect]::new(0, 0, 0, 0) }
  if ($windowProcess -ne $ProcessId) {
    # A program of the store is shown in a frame that belongs to Windows: its own process is the one of the windows inside. Only
    # those windows are read, every one of them (what is under the first of them is not the whole of the program's window), and
    # never what the frame holds besides (its own parts, or what another process shows in it): the process that the caller was told
    # about is the one that the walk is bound to. A window of the program that is not an immediate child of the frame is not found,
    # and is told as one that belongs to another program now.
    $inside = @()
    try {
      $belongs = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $ProcessId)
      $inside = @($window.FindAll([System.Windows.Automation.TreeScope]::Children, $belongs))
    } catch { $inside = @() }
    if ($inside.Count -eq 0) { Exit-Failure 'not-found' 'That window belongs to another program now.' }
    $walkRoots = $inside
  }
} catch {
  # Windows would not tell what the window is: it is there, and it cannot be read.
  $unreadable = $true
}

$app = $null
try { $app = [System.Diagnostics.Process]::GetProcessById($ProcessId).ProcessName } catch { }

$controls = New-Object 'System.Collections.Generic.List[string]'
$texts = New-Object 'System.Collections.Generic.List[string]'
# The nodes whose children are to be asked for. Those in view come first and those that are off screen only when none in view is
# left (a scrolled-out or hidden node often comes before the pane that is in view, and its subtree must not use up the nodes that
# may be visited, or the time, before the controls that a person sees).
$queue = New-Object 'System.Collections.Generic.Queue[object]'
$later = New-Object 'System.Collections.Generic.Queue[object]'
# A limit was reached (controls, nodes visited, time, depth with something under it): what is after it was not read.
$truncated = $false
# A step of the walk failed (a node that cannot be read, a first child or a next sibling that cannot be asked for): what is after
# it, or under it, was not read, and the reply says that, apart from a limit that was reached: controls may be missing anywhere
# in the list, not only at its end. The walk goes on with the nodes that can be read.
$partial = $false
# Something under a box that holds a secret (or that cannot be told from one that does) was left unread on purpose. It is a step
# that failed as far as the caller goes ($partial too), and the words that tell it say why.
$withheld = $false
$textCut = $false
$failedReads = 0
$visits = 0
# The processes, other than the window's, that a node belongs to or lies under (see `pids` above): none for the node that the walk
# starts from, and for each node below the ones of the nodes above it, and its own when it is not the window's.
$noOthers = [int[]]@()
if (-not $unreadable) {
  foreach ($root in $walkRoots) { $queue.Enqueue(@($root, 0, $noOthers)) }
}

while (($queue.Count -gt 0 -or $later.Count -gt 0) -and -not $truncated) {
  if ($queue.Count -gt 0) { $item = $queue.Dequeue() } else { $item = $later.Dequeue() }
  $depth = [int]$item[1]
  $above = [int[]]$item[2]
  # A node whose first child is asked for is a call to another program that may take long: the time is looked at before each.
  if ([DateTime]::UtcNow -gt $deadline) {
    $truncated = $true
    break
  }
  $child = $null
  try { $child = $walker.GetFirstChild($item[0]) } catch { $failedReads++; $partial = $true }
  while ($null -ne $child) {
    if ($controls.Count -ge $limit -or $visits -ge $visitLimit -or [DateTime]::UtcNow -gt $deadline) {
      $truncated = $true
      break
    }
    $visits++
    try {
      # PowerShell gives $null, and no error, for a property whose getter fails: a node that gave nothing for a flag, a place or a
      # type is told by that, and is a step that failed, as if it had thrown (it is not listed, what is under it is not walked, the
      # read is not whole). What a node whose Current is $null gives is $null for every property, which the first of them tells.
      # A name is text, which a program gives as nothing for a node that has none (a pane that is not named): it is read through its
      # getter method, which fails when it cannot be read, and nothing is the empty text.
      $info = $child.Current
      $offscreen = $info.IsOffscreen
      if ($null -eq $offscreen) { throw 'A node cannot be read.' }
      # What the node is is asked of every node, in view or not, and so is whether an edit box or a document holds a secret: nothing
      # is walked under one that does, wherever it lies (an off-screen box may hold boxes that are in view, and a box that has no
      # place that can be used may hold boxes that have). A type that gave nothing gives no name either.
      $kind = $info.ControlType.ProgrammaticName
      if ($null -eq $kind) { throw 'A node cannot be read.' }
      # Whose the node is is asked of every node, in view or not: what lies under a node of another program is of that program too,
      # whatever process each node under it belongs to, and the caller judges the programs by these (see `pids` above). A node that
      # does not say is a step that failed: it is not listed, and nothing under it is walked.
      $owner = $info.ProcessId
      if ($null -eq $owner) { throw 'A node cannot be read.' }
      $others = $above
      if ($owner -ne $ProcessId -and $above -notcontains $owner) { $others = [int[]](@($above) + [int]$owner) }
      $othersJson = ''
      if ($others.Count -gt 0) { $othersJson = ',"pids":[' + ($others -join ',') + ']' }
      # An edit box or a document is told from one that holds a secret before anything of it is kept or walked. A box that holds one,
      # or of which a property that it is told by cannot be read (so that it is not known to hold none), gives only what is
      # generic of it: what kind of control it is, where it is, whether it is enabled and has the keys. Not its name (some
      # providers put what is typed in the name), not its id, not its words, and nothing that is under it. Of one that cannot be
      # told, the read says that a step failed.
      $holdsWords = ($kind -eq 'ControlType.Edit') -or ($kind -eq 'ControlType.Document')
      $secret = $false
      if ($holdsWords) {
        $secret = Test-Secret $info
        if ($script:secretUnread) { $partial = $true }
      } elseif ($kind -eq 'ControlType.Pane') {
        # A classic edit box that Windows gives no edit control for is a pane whose name is the words that it holds, a password box's included: it cannot be told from one that holds a secret, so it is taken
        # for one, and so is a pane whose class cannot be read, which is a step that failed. A box that is left out whole is none, as an edit box that holds a secret is none.
        try { $secret = [string]$info.get_ClassName() -match 'edit|textbox|memo' } catch { $secret = $true; $partial = $true }
      }
      if (-not $offscreen) {
        $rect = $info.BoundingRectangle
        if ($null -eq $rect) { throw 'A node cannot be read.' }
        if (Test-UsableRect $rect) {
          $name = $info.get_Name()
          if ($null -eq $name) { $name = '' }
          $enabled = $info.IsEnabled
          if ($null -eq $enabled) { throw 'A node cannot be read.' }
          $focused = $info.HasKeyboardFocus
          if ($null -eq $focused) { throw 'A node cannot be read.' }
          $idText = ''
          $nameCut = $false
          $state = ''
          $stateUnread = $false
          if ($secret) {
            $name = ''
          } else {
            $idText = Get-RuntimeId $child
            $nameCut = $name.Length -gt $maxNameChars
            $name = Cut-Text $name $maxNameChars
            if ($stateKinds -contains $kind) {
              $state = Get-State $child
              # A state that cannot be read is no state, and is not a state that is none: the control is listed without one, it is
              # told that its state could not be read, and the read says that a step failed.
              if ($script:stateUnread) {
                $partial = $true
                $stateUnread = $true
              }
            }
          }
          $controls.Add('{"id":' + (ConvertTo-JsonString $idText) + ',"name":' + (ConvertTo-JsonString $name) +
            ',"kind":' + (ConvertTo-JsonString $kind) + ',' + (Get-RectJson $rect) +
            ',"enabled":' + (ConvertTo-JsonBool $enabled) + ',"focused":' + (ConvertTo-JsonBool $focused) +
            ',"state":' + (ConvertTo-JsonString $state) + ',"stateUnread":' + (ConvertTo-JsonBool $stateUnread) +
            ',"nameCut":' + (ConvertTo-JsonBool $nameCut) + $othersJson + '}')
          if ($holdsWords -and -not $secret) {
            if ($texts.Count -lt $textLimit) {
              $script:wordsLeft = $false
              $words = Read-Words $child
              if ($script:wordsLeft) { $textCut = $true }
              if ($null -ne $words -and $words.Length -gt 0) {
                if ($words.Length -ge $charLimit) { $textCut = $true }
                # What names the box goes with its words, so that the caller can judge once more whether it holds a secret.
                $named = (@(Get-Names $info | Where-Object { -not [string]::IsNullOrEmpty($_) } |
                  ForEach-Object { ConvertTo-JsonString (Cut-Text ([string]$_) $maxNameChars) })) -join ','
                $texts.Add('{"control":' + (ConvertTo-JsonString $name) + ',"named":[' + $named + '],"text":' +
                  (ConvertTo-JsonString (Cut-Text $words $charLimit)) + ',' + (Get-RectJson $rect) + $othersJson + '}')
              }
            } else {
              $textCut = $true
            }
          }
        }
      }
      # A container that is off screen may hold controls that are on screen (scrolled-in items, the pane of a store app): its
      # children are asked for as well, and only the container itself is left out of the list. Where the depth that is gone to
      # is reached the node is not expanded, and the read is not whole if it has something under it (a node in view or off
      # screen alike): its first child is asked for once, and a node that cannot be asked is a failed read. Nothing is asked for
      # under a box that holds a secret, or that cannot be told from one that does, and none of its children is put in either
      # queue: that is no limit that was reached (the depth that is gone to included), and it counts against none. The read is
      # told to have left something out only when the box has something under it (its first child is asked for once, as at the
      # depth that is gone to), so that a password box that has nothing under it is no step that failed.
      if ($secret) {
        if ([DateTime]::UtcNow -gt $deadline) {
          $truncated = $true
        } elseif ($null -ne $walker.GetFirstChild($child)) {
          $withheld = $true
          $partial = $true
        }
      } elseif ($depth -lt $maxDepth) {
        if ($offscreen) { $later.Enqueue(@($child, ($depth + 1), $others)) } else { $queue.Enqueue(@($child, ($depth + 1), $others)) }
      } elseif ([DateTime]::UtcNow -gt $deadline) {
        $truncated = $true
      } elseif ($null -ne $walker.GetFirstChild($child)) {
        $truncated = $true
      }
    } catch { $failedReads++; $partial = $true }
    # The next sibling is asked of another program as well, and what takes the time that is left is not asked for: the read is cut.
    if ([DateTime]::UtcNow -gt $deadline) {
      $truncated = $true
      break
    }
    try { $child = $walker.GetNextSibling($child) } catch { $child = $null; $partial = $true }
  }
}

# Nothing could be read of a window that has controls: Windows does not let this program in. A window whose root has no child at
# all is not one that is empty either: a program that draws its own controls gives none, and what it shows is not known.
if ($controls.Count -eq 0 -and ($failedReads -gt 0 -or $visits -eq 0)) { $unreadable = $true }

if ($null -eq $title) { $title = '' }
# The title once the reading is over: a window that was another by then was read as two, and the caller does not use it. A name
# that cannot be read again (the window is gone, or does not answer: PowerShell gives $null, and no error, for a property whose
# getter fails, so the name is read through its getter method, which fails) is no title to confirm the read by: it is told as null,
# which is neither a window that is gone nor a read that is whole, and the caller does not use that read either. A window that gives
# nothing for its name (an untitled one) has the empty text for it.
$titleEnd = $title
$titleEndJson = 'null'
if ($unreadable) {
  $titleEndJson = ConvertTo-JsonString $titleEnd
} else {
  try {
    $nameNow = $window.Current.get_Name()
    $titleEnd = [string]$nameNow
    $titleEndJson = ConvertTo-JsonString $titleEnd
  } catch { }
}
$appJson = 'null'
if ($null -ne $app) { $appJson = ConvertTo-JsonString $app }
Write-Result ('{"window":{"handle":"' + $WindowHandle + '","pid":' + $ProcessId + ',"title":' + (ConvertTo-JsonString $title) +
  ',"titleEnd":' + $titleEndJson +
  ',"app":' + $appJson + ',' + (Get-RectJson $windowRect) + '},"controls":[' + ($controls -join ',') + '],"texts":[' +
  ($texts -join ',') + '],"truncated":' + (ConvertTo-JsonBool $truncated) + ',"failed":' + (ConvertTo-JsonBool $partial) +
  ',"withheld":' + (ConvertTo-JsonBool $withheld) +
  ',"textCut":' + (ConvertTo-JsonBool $textCut) + ',"unreadable":' + (ConvertTo-JsonBool $unreadable) + '}')
