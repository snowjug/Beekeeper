/**
 * What a model is told a command did: the cards a command makes for the user, as a few lines of plain text. It
 * is data, not instructions: the executor puts it in an untrusted block before a model reads it.
 */
import type { Card, CommandResult } from '@shared/cards';

const MAX_ITEMS = 20;
/**
 * The most text of one result that is kept to be scanned for injection. What a model is shown is cut shorter by the
 * wrapper that scans it: the scan sees everything that is kept here, and not only what is shown.
 */
const MAX_CHARS = 100_000;

function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} hours` : `${hours} hours ${rest} minutes`;
}

function cardText(card: Card): string {
  switch (card.kind) {
    case 'text':
      return card.title === undefined ? card.markdown : `${card.title}: ${card.markdown}`;
    case 'answer':
      return card.markdown;
    case 'status':
      return card.detail === undefined ? card.title : `${card.title}. ${card.detail}`;
    case 'time':
      return `${card.timeText} on ${card.dateText} (${card.zone})`;
    case 'weather': {
      const focus = card.days[card.focusDay] ?? card.days[0];
      const now = `${card.place}: ${Math.round(card.current.temp)} degrees, ${card.current.summary}`;
      const day =
        focus === undefined
          ? ''
          : `. ${focus.label}: ${focus.summary}, ${Math.round(focus.tempMin)} to ${Math.round(focus.tempMax)} degrees, ${focus.precipChance}% chance of rain`;
      return `${now}${day}${card.verdict === undefined ? '' : `. ${card.verdict}`}`;
    }
    case 'battery':
      return card.hasBattery
        ? `Battery ${card.percent ?? '?'}%, ${card.charging ? 'charging' : 'not charging'}${
            card.minutesRemaining === undefined
              ? ''
              : `, about ${minutesText(card.minutesRemaining)} left`
          }`
        : 'This PC has no battery.';
    case 'sysinfo':
      return `${card.os}. Processor ${card.cpu.usagePercent}% busy. Memory ${card.memory.usagePercent}% used. Disk ${card.disk.drive} ${card.disk.usagePercent}% used. Up for ${minutesText(Math.floor(card.uptimeSeconds / 60))}.`;
    case 'calc':
      return `${card.expression} = ${card.resultText}`;
    case 'conversion':
      return `${card.fromText} = ${card.toText}`;
    case 'definition': {
      const meanings = card.meanings.slice(0, 2).map((meaning) => {
        const first = meaning.definitions[0]?.definition ?? '';
        return `${meaning.partOfSpeech}: ${first}`;
      });
      return `${card.word}${card.phonetic === undefined ? '' : ` ${card.phonetic}`}. ${meanings.join('; ')}`;
    }
    case 'timer':
      return `${card.timerType} "${card.label}" is ${card.state}${card.state === 'running' ? `, ends at ${new Date(card.endsAt).toISOString()}` : ''}`;
    case 'notes': {
      const notes = card.notes.slice(0, MAX_ITEMS).map((note) => `- ${note.text}`);
      return `${card.title} (${card.total} in all)${notes.length === 0 ? '' : `:\n${notes.join('\n')}`}`;
    }
    case 'gallery':
      return 'The list of commands Beekeeper understands.';
    case 'confirm':
      return `Waiting for the user to confirm: ${card.title}`;
    case 'countdown':
      return `Counting down: ${card.title}`;
    case 'search':
      return `Opened a ${card.engine} search for "${card.query}" in the browser.`;
    case 'screenshot':
      return 'A screenshot was taken and opened in Capture Studio.';
    case 'task':
      return `A task is ${card.task.state}.`;
  }
}

/** The text of a result: one line per card, cut to a length that can still be scanned (the model is shown less). */
export function observationOf(result: CommandResult): string {
  const lines = result.cards.map(cardText).filter((text) => text.trim() !== '');
  const text = lines.length > 0 ? lines.join('\n') : (result.speech ?? 'Done.');
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}\u2026` : text;
}
